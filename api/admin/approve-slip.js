const admin = require("firebase-admin");
const { checkIsAdmin } = require("../_lib/admins");
const { rateLimit, clientIp } = require("../_lib/rate-limit");
const { isValidNuid } = require("../_lib/validate");
const { isValidMonthId, computeMonthLedger, updateMonthsPaidCounts } = require("../_lib/months");
const { writeAuditLog } = require("../_lib/audit");

/* ------------------------------------------------------------
   Approves a pending payment slip with Auto-Cascading Allocation.
   Allocates funds to close out oldest unpaid balances first.
   Supports monthId="ALL" or specific monthId.
------------------------------------------------------------ */

if (!admin.apps.length) {
  const saJson = Buffer.from(
    process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || "",
    "base64"
  ).toString("utf8");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(saJson))
  });
}

module.exports = async function handler(request, response) {
  if (request.method !== "POST") {
    response.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    if (rateLimit(`approve-slip:${clientIp(request)}`, { limit: 30, windowMs: 60_000 }).limited) {
      response.status(429).json({ error: "Too many requests, please slow down" });
      return;
    }

    const authHeader = request.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!idToken) {
      response.status(401).json({ error: "Missing auth token" });
      return;
    }

    const decoded = await admin.auth().verifyIdToken(idToken);
    const email = (decoded.email || "").toLowerCase();
    const isGoogle = decoded.firebase && decoded.firebase.sign_in_provider === "google.com";
    const isVerified = !!decoded.email_verified || isGoogle;

    if (!isVerified || !(await checkIsAdmin(email))) {
      response.status(403).json({ error: "Not an approved admin", email });
      return;
    }

    const { nuid, monthId, verifiedAmount } = request.body || {};
    if (!nuid || typeof nuid !== "string") {
      response.status(400).json({ error: "Missing nuid" });
      return;
    }
    if (!isValidNuid(nuid)) {
      response.status(400).json({ error: "Invalid Nu ID format" });
      return;
    }
    if (monthId !== "ALL" && !isValidMonthId(monthId)) {
      response.status(400).json({ error: "Invalid monthId" });
      return;
    }
    if (typeof verifiedAmount !== "number" || verifiedAmount <= 0 || !isFinite(verifiedAmount)) {
      response.status(400).json({ error: "verifiedAmount must be a positive number" });
      return;
    }

    const db = admin.firestore();

    try {
      await db.runTransaction(async (transaction) => {
        const userMonthsSnap = await transaction.get(db.collection("payments").doc(nuid).collection("months"));
        const userMonthsMap = {};
        let targetMonthRef = null;
        let slipData = null;

        // Identify target month doc and slip data (sort chronologically so
        // monthId === "ALL" deterministically picks the oldest pending slip)
        let targetMonthId = null;
        const sortedUserMonthDocs = userMonthsSnap.docs
          .slice()
          .sort((a, b) => a.id.localeCompare(b.id));

        sortedUserMonthDocs.forEach((d) => {
          const data = d.data();
          userMonthsMap[d.id] = data;
          if (!targetMonthRef && (monthId === "ALL" || d.id === monthId) && data.reviewStatus === "pending") {
            targetMonthRef = d.ref;
            targetMonthId = d.id;
            slipData = data;
          }
        });

        if (!targetMonthRef && monthId !== "ALL") {
          targetMonthRef = db.collection("payments").doc(nuid).collection("months").doc(monthId);
          targetMonthId = monthId;
          const snap = await transaction.get(targetMonthRef);
          if (snap.exists && snap.data().reviewStatus === "pending") {
            slipData = snap.data();
          }
        }

        if (!targetMonthRef || !slipData) {
          throw new Error("NO_PENDING_SLIP");
        }

        // Use the admin-verified amount — NOT the student-declared slipData.amountPaid.
        // slipData.amountPaid is kept as a display-only/audit field.
        let fundsToAllocate = verifiedAmount;
        const slipSubmittedMs =
          slipData.submittedAt && typeof slipData.submittedAt.toMillis === "function"
            ? slipData.submittedAt.toMillis()
            : Date.now();

        const monthsSnap = await transaction.get(db.collection("months"));
        const allMonths = monthsSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => a.id.localeCompare(b.id));

        // Order of allocation:
        // If specific month (targetMonthId), allocate to targetMonthId first, then remaining months sorted oldest first.
        // If monthId === "ALL", sort all months oldest first.
        let allocationOrder = [];
        if (targetMonthId && targetMonthId !== "ALL") {
          const targetDef = allMonths.find((m) => m.id === targetMonthId) || { id: targetMonthId };
          const otherMonths = allMonths.filter((m) => m.id !== targetMonthId);
          allocationOrder = [targetDef, ...otherMonths];
        } else {
          allocationOrder = [...allMonths];
        }

        let targetMonthUpdated = false;
        const allocations = {};
        const pendingWrites = [];

        // Compute ALL allocations across every month BEFORE calling transaction.set,
        // so targetMonthRef receives the COMPLETE allocations map (including cascaded months).
        for (const mDef of allocationOrder) {
          const mId = mDef.id;
          const mSnap = userMonthsMap[mId] || {};
          const ledger = computeMonthLedger(mDef, mSnap, slipSubmittedMs);
          const mTarget = ledger.baseAmount;
          const mPaid = ledger.paidAmount;
          const mRemaining = ledger.remainingBalance;

          const mRef = db.collection("payments").doc(nuid).collection("months").doc(mId);
          const updatePayload = {};

          if (mRemaining > 0 && fundsToAllocate > 0) {
            const allocated = Math.min(fundsToAllocate, mRemaining);
            const newPaidAmount = mPaid + allocated;
            const newRemaining = Math.max(0, ledger.totalDue - newPaidAmount);
            const isPaid = newPaidAmount >= ledger.totalDue && ledger.totalDue > 0;

            fundsToAllocate -= allocated;
            allocations[mId] = allocated;

            updatePayload.targetAmount = mTarget;
            updatePayload.paidAmount = newPaidAmount;
            updatePayload.remainingBalance = newRemaining;
            updatePayload.paid = isPaid;
            if (isPaid) {
              updatePayload.lateFee = ledger.lateFee;
              updatePayload.daysLate = ledger.daysLate;
            }
          }

          if (mRef.path === targetMonthRef.path) {
            updatePayload.reviewStatus = "approved";
            updatePayload.approvedBy = email;
            updatePayload.approvedAt = admin.firestore.FieldValue.serverTimestamp();
            updatePayload.allocations = allocations;
            updatePayload.verifiedAmount = verifiedAmount; // admin-confirmed amount (audit trail)
            updatePayload.rejectReason = admin.firestore.FieldValue.delete();
            updatePayload.rejectedBy = admin.firestore.FieldValue.delete();
            updatePayload.rejectedAt = admin.firestore.FieldValue.delete();
            targetMonthUpdated = true;
          }

          if (Object.keys(updatePayload).length > 0) {
            pendingWrites.push({ ref: mRef, payload: updatePayload });
          }
        }

        for (const { ref, payload } of pendingWrites) {
          transaction.set(ref, payload, { merge: true });
        }

        if (!targetMonthUpdated) {
          transaction.set(
            targetMonthRef,
            {
              paid: true,
              reviewStatus: "approved",
              approvedBy: email,
              approvedAt: admin.firestore.FieldValue.serverTimestamp(),
              allocations,
              verifiedAmount, // admin-confirmed amount (audit trail)
              rejectReason: admin.firestore.FieldValue.delete(),
              rejectedBy: admin.firestore.FieldValue.delete(),
              rejectedAt: admin.firestore.FieldValue.delete()
            },
            { merge: true }
          );
        }
      });
    } catch (txErr) {
      if (txErr.message === "NO_PENDING_SLIP") {
        response.status(404).json({ error: "No pending slip for this nuid" });
        return;
      }
      throw txErr;
    }

    await writeAuditLog(db, "approve_slip", email, { nuid, monthId });

    // Update aggregate paidCount & totalUsers on each month doc (best-effort)
    await updateMonthsPaidCounts(db);

    response.status(200).json({ ok: true });
  } catch (err) {
    console.error("Admin approve-slip failed:", err);
    response.status(500).json({ error: "Internal server error" });
  }
};
