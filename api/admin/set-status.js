const admin = require("firebase-admin");
const { checkIsAdmin } = require("../_lib/admins");
const { rateLimit, clientIp } = require("../_lib/rate-limit");
const { isValidNuid } = require("../_lib/validate");
const { isValidMonthId, updateMonthsPaidCounts } = require("../_lib/months");
const { writeAuditLog } = require("../_lib/audit");

const VALID_STATUSES = ["normal", "termination", "unpaid", "partial"];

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
    if (rateLimit(`set-status:${clientIp(request)}`, { limit: 30, windowMs: 60_000 }).limited) {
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

    const { nuid, status, confirm, paidAmount, monthId } = request.body || {};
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
    if (!VALID_STATUSES.includes(status)) {
      response.status(400).json({ error: "Invalid status" });
      return;
    }
    if (monthId !== undefined && monthId !== null && monthId !== "ALL" && !isValidMonthId(monthId)) {
      response.status(400).json({ error: "Invalid monthId" });
      return;
    }

    let pAmt = null;
    if (status === "partial") {
      pAmt = Number(paidAmount);
      if (!Number.isFinite(pAmt) || pAmt < 0) {
        response.status(400).json({ error: "Invalid or missing paidAmount for partial status" });
        return;
      }
    }

    const db = admin.firestore();

    const userRef = db.collection("users").doc(nuid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      response.status(404).json({ error: "Student ID does not exist in the roster" });
      return;
    }

    const paymentRef = db.collection("payments").doc(nuid);
    await paymentRef.set(
      {
        studentStatus: status,
        statusSetBy: email,
        statusSetAt: admin.firestore.FieldValue.serverTimestamp()
      },
      { merge: true }
    );

    // If status is "normal", mark selected month (or all months) as paid
    if (status === "normal") {
      if (monthId && monthId !== "ALL") {
        const userMonthRef = paymentRef.collection("months").doc(monthId);
        const [userMonthSnap, monthDefSnap] = await Promise.all([
          userMonthRef.get(),
          db.collection("months").doc(monthId).get()
        ]);

        let mTarget = 0;
        if (userMonthSnap.exists) {
          const data = userMonthSnap.data();
          mTarget = data.targetAmount || data.amount || 0;
        }
        if (mTarget <= 0 && monthDefSnap.exists) {
          mTarget = monthDefSnap.data().amount || 0;
        }

        await userMonthRef.set(
          {
            targetAmount: mTarget,
            paidAmount: mTarget,
            remainingBalance: 0,
            paid: true,
            reviewStatus: "approved",
            approvedBy: email,
            approvedAt: admin.firestore.FieldValue.serverTimestamp()
          },
          { merge: true }
        );
      } else {
        const [monthsSnap, userMonthsSnap] = await Promise.all([
          db.collection("months").get(),
          paymentRef.collection("months").get()
        ]);
        const userMonthsMap = {};
        userMonthsSnap.docs.forEach((d) => { userMonthsMap[d.id] = d.data(); });

        const batch = db.batch();
        monthsSnap.docs.forEach((mDoc) => {
          const mId = mDoc.id;
          const uData = userMonthsMap[mId] || {};
          const mTarget = uData.targetAmount || uData.amount || mDoc.data().amount || 0;
          batch.set(
            paymentRef.collection("months").doc(mId),
            {
              targetAmount: mTarget,
              paidAmount: mTarget,
              remainingBalance: 0,
              paid: true,
              reviewStatus: "approved",
              approvedBy: email,
              approvedAt: admin.firestore.FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        });
        if (monthsSnap.size > 0) {
          await batch.commit();
        }
      }
    }

    // If status is "partial", record custom paidAmount onto month subcollection doc(s)
    if (status === "partial") {
      if (monthId && monthId !== "ALL") {
        const userMonthRef = paymentRef.collection("months").doc(monthId);
        const userMonthSnap = await userMonthRef.get();

        let mTarget = 0;
        if (userMonthSnap.exists) {
          const data = userMonthSnap.data();
          mTarget = data.targetAmount || data.amount || 0;
        }
        if (mTarget <= 0) {
          const monthDefSnap = await db.collection("months").doc(monthId).get();
          if (monthDefSnap.exists) {
            mTarget = monthDefSnap.data().amount || 0;
          }
        }

        const isPaid = pAmt >= mTarget && mTarget > 0;
        const newRemaining = Math.max(0, mTarget - pAmt);

        await userMonthRef.set(
          {
            targetAmount: mTarget,
            paidAmount: pAmt,
            remainingBalance: newRemaining,
            paid: isPaid,
            reviewStatus: "approved",
            approvedBy: email,
            approvedAt: admin.firestore.FieldValue.serverTimestamp()
          },
          { merge: true }
        );

        if (isPaid) {
          await paymentRef.set({ studentStatus: "normal" }, { merge: true });
        }
      } else {
        // Cascade paidAmount across open months ordered oldest to newest;
        // zero out any remaining months that previously had a paid balance.
        const [monthsSnap, userMonthsSnap] = await Promise.all([
          db.collection("months").get(),
          paymentRef.collection("months").get()
        ]);
        const allMonths = monthsSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => a.id.localeCompare(b.id));

        const userMonthsMap = {};
        userMonthsSnap.docs.forEach((d) => {
          userMonthsMap[d.id] = d.data();
        });

        let fundsRemaining = pAmt;
        const batch = db.batch();
        let writeCount = 0;

        for (const mDef of allMonths) {
          const mId = mDef.id;
          const uData = userMonthsMap[mId] || {};
          const mTarget = uData.targetAmount || uData.amount || mDef.amount || 0;
          const mRef = paymentRef.collection("months").doc(mId);

          const allocated = fundsRemaining > 0 ? Math.min(fundsRemaining, mTarget) : 0;
          fundsRemaining = Math.max(0, fundsRemaining - allocated);
          const isPaid = allocated >= mTarget && mTarget > 0;
          const rem = Math.max(0, mTarget - allocated);

          const hadExistingBalance = !!(uData.paid || (typeof uData.paidAmount === "number" && uData.paidAmount > 0));
          if (allocated > 0 || hadExistingBalance) {
            batch.set(
              mRef,
              {
                targetAmount: mTarget,
                paidAmount: allocated,
                remainingBalance: rem,
                paid: isPaid,
                reviewStatus: allocated > 0 ? "approved" : "rejected",
                approvedBy: email,
                approvedAt: admin.firestore.FieldValue.serverTimestamp()
              },
              { merge: true }
            );
            writeCount++;
          }
        }

        if (writeCount > 0) {
          await batch.commit();
        }
      }
    }

    // If status is set to "unpaid", reset ONLY the selected month (or all months if monthId === "ALL" / omitted)
    if (status === "unpaid") {
      const monthsSubcollRef = paymentRef.collection("months");
      const resetPayload = (mTarget) => ({
        paid: false,
        paidAmount: 0,
        remainingBalance: mTarget,
        reviewStatus: "rejected",
        slipUrl: admin.firestore.FieldValue.delete(),
        slipPublicId: admin.firestore.FieldValue.delete(),
        fileName: admin.firestore.FieldValue.delete(),
        amountPaid: admin.firestore.FieldValue.delete(),
        verifiedAmount: admin.firestore.FieldValue.delete(),
        paymentMode: admin.firestore.FieldValue.delete(),
        allocations: admin.firestore.FieldValue.delete(),
        approvedBy: admin.firestore.FieldValue.delete(),
        approvedAt: admin.firestore.FieldValue.delete(),
        rejectedAt: admin.firestore.FieldValue.serverTimestamp(),
        rejectedBy: email
      });

      if (monthId && monthId !== "ALL") {
        const userMonthRef = monthsSubcollRef.doc(monthId);
        const [userMonthSnap, monthDefSnap] = await Promise.all([
          userMonthRef.get(),
          db.collection("months").doc(monthId).get()
        ]);
        const existingData = userMonthSnap.exists ? userMonthSnap.data() : {};
        const mTarget = existingData.targetAmount || existingData.amount || (monthDefSnap.exists ? monthDefSnap.data().amount || 0 : 0);
        await userMonthRef.set(resetPayload(mTarget), { merge: true });
      } else {
        const userMonthsSnap = await monthsSubcollRef.get();
        const batch = db.batch();

        userMonthsSnap.docs.forEach((d) => {
          const data = d.data();
          const mTarget = data.targetAmount || data.amount || 0;
          batch.set(monthsSubcollRef.doc(d.id), resetPayload(mTarget), { merge: true });
        });

        if (userMonthsSnap.size > 0) {
          await batch.commit();
        }
      }
    }

    await writeAuditLog(db, "set_status", email, { nuid, studentStatus: status, paidAmount, monthId });
    await updateMonthsPaidCounts(db);

    response.status(200).json({ ok: true });
  } catch (err) {
    console.error("Admin set-status failed:", err);
    response.status(500).json({ error: "Internal server error" });
  }
};
