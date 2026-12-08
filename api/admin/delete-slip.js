const admin = require("firebase-admin");
const cloudinary = require("cloudinary").v2;
const { checkIsAdmin } = require("../_lib/admins");
const { rateLimit, clientIp } = require("../_lib/rate-limit");
const { isValidNuid } = require("../_lib/validate");
const { isValidMonthId, computeMonthLedger, markStatsCacheStale } = require("../_lib/months");
const { writeAuditLog } = require("../_lib/audit");

/* ------------------------------------------------------------
   Deletes/Rejects a payment slip from Cloudinary and resets the
   student's payment & ledger status across months.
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

cloudinary.config({
  cloud_name: "egcc6hml",
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

module.exports = async function handler(request, response) {
  if (request.method !== "POST") {
    response.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    if (rateLimit(`delete-slip:${clientIp(request)}`, { limit: 30, windowMs: 60_000 }).limited) {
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

    const { nuid, monthId, slipPublicId, confirm, rejectReason } = request.body || {};
    const cleanRejectReason = typeof rejectReason === "string"
      ? rejectReason.replace(/[<>"'&]/g, "").trim().slice(0, 200)
      : "";
    if (confirm !== true) {
      response.status(400).json({ error: "Missing confirmation: set confirm=true to proceed with this destructive action" });
      return;
    }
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

    const db = admin.firestore();
    const paymentRef = db.collection("payments").doc(nuid);
    const monthsSubcollRef = paymentRef.collection("months");

    let publicIdToDelete = slipPublicId || null;

    try {
      await db.runTransaction(async (transaction) => {
        // 1. ALL READS FIRST
        const userMonthsSnap = await transaction.get(monthsSubcollRef);
        const monthsSnap = await transaction.get(db.collection("months"));

        const monthsDefMap = {};
        monthsSnap.docs.forEach((d) => {
          monthsDefMap[d.id] = d.data();
        });

        const userMonthsMap = {};
        let targetDocRef = null;
        let slipData = null;

        const sortedUserMonthDocs = userMonthsSnap.docs
          .slice()
          .sort((a, b) => a.id.localeCompare(b.id));

        sortedUserMonthDocs.forEach((d) => {
          const data = d.data();
          userMonthsMap[d.id] = data;

          if (publicIdToDelete && data.slipPublicId === publicIdToDelete) {
            targetDocRef = d.ref;
            slipData = data;
          } else if (!targetDocRef && (monthId === "ALL" || d.id === monthId) && data.reviewStatus === "pending") {
            targetDocRef = d.ref;
            slipData = data;
          }
        });

        if (!targetDocRef && monthId !== "ALL") {
          targetDocRef = monthsSubcollRef.doc(monthId);
          const snap = await transaction.get(targetDocRef);
          if (snap.exists) {
            slipData = snap.data();
          }
        }

        if (!targetDocRef) {
          throw new Error("SLIP_NOT_FOUND");
        }

        if (!publicIdToDelete && slipData?.slipPublicId) {
          publicIdToDelete = slipData.slipPublicId;
        }

        const isApprovedSlip = slipData && slipData.reviewStatus === "approved";
        const allocations = (isApprovedSlip && slipData.allocations && typeof slipData.allocations === "object")
          ? slipData.allocations
          : null;

        const fallbackApprovedAmount = (typeof slipData?.verifiedAmount === "number" && slipData.verifiedAmount > 0)
          ? slipData.verifiedAmount
          : (typeof slipData?.amountPaid === "number" && slipData.amountPaid > 0 ? slipData.amountPaid : 0);

        let amountToDeduct = isApprovedSlip ? fallbackApprovedAmount : 0;

        const clearSlipFields = {
          reviewStatus: "rejected",
          rejectedBy: email,
          rejectedAt: admin.firestore.FieldValue.serverTimestamp(),
          rejectReason: cleanRejectReason || admin.firestore.FieldValue.delete(),
          slipUrl: admin.firestore.FieldValue.delete(),
          slipPublicId: admin.firestore.FieldValue.delete(),
          slipHash: admin.firestore.FieldValue.delete(),
          fileName: admin.firestore.FieldValue.delete(),
          amountPaid: admin.firestore.FieldValue.delete(),
          verifiedAmount: admin.firestore.FieldValue.delete(),
          paymentMode: admin.firestore.FieldValue.delete(),
          approvedBy: admin.firestore.FieldValue.delete(),
          approvedAt: admin.firestore.FieldValue.delete(),
          allocations: admin.firestore.FieldValue.delete(),
          lateFeeAtSubmission: admin.firestore.FieldValue.delete(),
          daysLateAtSubmission: admin.firestore.FieldValue.delete()
        };

        let targetAlreadyWritten = false;

        // 2. ALL WRITES AFTER READS
        if (allocations && Object.keys(allocations).length > 0) {
          // Precise allocation reversal: deduct exactly what this specific slip contributed to each month
          Object.entries(allocations).forEach(([mId, allocatedAmount]) => {
            const mRef = monthsSubcollRef.doc(mId);
            const mSnap = userMonthsMap[mId] || {};
            const mDef = monthsDefMap[mId] || {};
            const mTarget = mSnap.targetAmount || mSnap.amount || mDef.amount || 0;
            const mPaid = mSnap.paidAmount || (mSnap.paid ? mTarget : 0);
            const newPaidAmount = Math.max(0, mPaid - (Number(allocatedAmount) || 0));
            const updatedLedger = computeMonthLedger(mDef, {
              ...mSnap,
              paid: false,
              reviewStatus: "rejected",
              paidAmount: newPaidAmount
            });
            const isPaid = updatedLedger.paid;
            const newRemaining = updatedLedger.remainingBalance;

            const updatePayload = {
              targetAmount: mTarget,
              paidAmount: newPaidAmount,
              remainingBalance: newRemaining,
              paid: isPaid
            };
            if (!isPaid) {
              updatePayload.lateFee = admin.firestore.FieldValue.delete();
              updatePayload.daysLate = admin.firestore.FieldValue.delete();
            }

            if (mRef.path === targetDocRef.path) {
              Object.assign(updatePayload, clearSlipFields);
              targetAlreadyWritten = true;
            }

            transaction.set(mRef, updatePayload, { merge: true });
          });
        } else if (amountToDeduct > 0) {
          // Fallback for legacy slips: deduct backwards
          const allMonthsDescending = monthsSnap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => b.id.localeCompare(a.id));

          for (const mDef of allMonthsDescending) {
            const mId = mDef.id;
            const mSnap = userMonthsMap[mId] || {};
            const mTarget = mSnap.targetAmount || mSnap.amount || mDef.amount || 0;
            const mPaid = mSnap.paidAmount || (mSnap.paid ? mTarget : 0);

            if (mPaid > 0 && amountToDeduct > 0) {
              const deduction = Math.min(amountToDeduct, mPaid);
              const newPaidAmount = Math.max(0, mPaid - deduction);
              const updatedLedger = computeMonthLedger(mDef, {
                ...mSnap,
                paid: false,
                reviewStatus: "rejected",
                paidAmount: newPaidAmount
              });
              const isPaid = updatedLedger.paid;
              const newRemaining = updatedLedger.remainingBalance;

              amountToDeduct -= deduction;

              const mRef = monthsSubcollRef.doc(mId);
              const updatePayload = {
                targetAmount: mTarget,
                paidAmount: newPaidAmount,
                remainingBalance: newRemaining,
                paid: isPaid
              };
              if (!isPaid) {
                updatePayload.lateFee = admin.firestore.FieldValue.delete();
                updatePayload.daysLate = admin.firestore.FieldValue.delete();
              }

              if (mRef.path === targetDocRef.path) {
                Object.assign(updatePayload, clearSlipFields);
                targetAlreadyWritten = true;
              }

              transaction.set(mRef, updatePayload, { merge: true });
            }
          }
        }

        if (!targetAlreadyWritten) {
          transaction.set(targetDocRef, clearSlipFields, { merge: true });
        }
      });
    } catch (txErr) {
      if (txErr.message === "SLIP_NOT_FOUND") {
        response.status(404).json({ error: "Slip not found for this student" });
        return;
      }
      throw txErr;
    }

    if (publicIdToDelete) {
      try {
        await cloudinary.uploader.destroy(publicIdToDelete, { resource_type: "image" });
      } catch (cErr) {
        console.warn("Cloudinary destroy warning:", cErr);
      }
    }

    await writeAuditLog(db, "delete_slip", email, {
      nuid,
      monthId,
      publicId: publicIdToDelete || null,
      rejectReason: cleanRejectReason || null
    });
    await markStatsCacheStale(db);

    response.status(200).json({ ok: true });
  } catch (err) {
    console.error("Admin delete-slip failed:", err);
    response.status(500).json({ error: "Internal server error" });
  }
};
