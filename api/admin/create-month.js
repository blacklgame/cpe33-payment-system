const admin = require("firebase-admin");
const { checkIsAdmin } = require("../_lib/admins");
const { rateLimit, clientIp } = require("../_lib/rate-limit");
const {
  monthIdOf,
  labelOf,
  lastDayOfMonth,
  isValidDueDate,
  computeMonthLedger,
  markStatsCacheStale
} = require("../_lib/months");
const { writeAuditLog } = require("../_lib/audit");

/* ------------------------------------------------------------
   Creates (or updates the amount of) a billing month, e.g.
   "February 2026, 80 baht". Admin-only, same auth pattern as
   every other api/admin/*.js file.

   The doc ID is always derived from {year, month} (see
   api/_lib/months.js), so calling this again for a month that
   already exists just updates its amount/label -- it does NOT
   touch any student's already-submitted slips for that month
   (submit-slip.js snapshots the amount onto the payment record
   at submission time, so changing a month's price later never
   silently changes what a past payment "cost").

   Requires the same env var as the other api/admin/*.js files:
   - FIREBASE_SERVICE_ACCOUNT_BASE64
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
    if (rateLimit(`create-month:${clientIp(request)}`, { limit: 20, windowMs: 60_000 }).limited) {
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
    const adminName = typeof decoded.name === "string" && decoded.name.trim() ? decoded.name.trim().slice(0, 120) : null;
    const isGoogle = decoded.firebase && decoded.firebase.sign_in_provider === "google.com";
    const isVerified = !!decoded.email_verified || isGoogle;

    if (!isVerified || !(await checkIsAdmin(email))) {
      response.status(403).json({ error: "Not an approved admin", email });
      return;
    }

    const { action, year, month, amount, dueDate, lateFeePerDay, lateFeeMax, monthId: reqMonthId } = request.body || {};

    const db = admin.firestore();

    if (action === "delete") {
      const targetMonthId = reqMonthId || (year && month ? monthIdOf(Number(year), Number(month)) : null);
      if (!targetMonthId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonthId)) {
        response.status(400).json({ error: "Invalid monthId" });
        return;
      }

      await db.collection("months").doc(targetMonthId).delete();
      await writeAuditLog(db, "delete_month", email, { monthId: targetMonthId });
      await markStatsCacheStale(db);
      response.status(200).json({ ok: true });
      return;
    }

    const yearNum = Number(year);
    const monthNum = Number(month);
    const amountNum = Number(amount);

    if (!Number.isInteger(yearNum) || yearNum < 2000 || yearNum > 2100) {
      response.status(400).json({ error: "Invalid year" });
      return;
    }
    if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
      response.status(400).json({ error: "Invalid month" });
      return;
    }
    if (!Number.isFinite(amountNum) || amountNum <= 0 || amountNum > 1_000_000) {
      response.status(400).json({ error: "Invalid amount" });
      return;
    }

    if (dueDate !== undefined && dueDate !== null && dueDate !== "" && !isValidDueDate(dueDate)) {
      response.status(400).json({ error: "Invalid dueDate (expected YYYY-MM-DD)" });
      return;
    }

    const hasRateInput = lateFeePerDay !== undefined && lateFeePerDay !== null && lateFeePerDay !== "";
    if (hasRateInput) {
      const r = Number(lateFeePerDay);
      if (!Number.isFinite(r) || r < 0 || r > 1000) {
        response.status(400).json({ error: "Invalid lateFeePerDay" });
        return;
      }
    }

    const hasMaxInput = lateFeeMax !== undefined && lateFeeMax !== null && lateFeeMax !== "";
    if (hasMaxInput) {
      const mx = Number(lateFeeMax);
      if (!Number.isFinite(mx) || mx < 0 || mx > 10_000) {
        response.status(400).json({ error: "Invalid lateFeeMax" });
        return;
      }
    }

    const monthId = monthIdOf(yearNum, monthNum);
    const monthRef = db.collection("months").doc(monthId);
    const existing = await monthRef.get();
    const existingData = existing.exists ? (existing.data() || {}) : {};

    let finalDueDate;
    if (!existing.exists) {
      finalDueDate = dueDate === "" || dueDate === null ? null : (dueDate || lastDayOfMonth(yearNum, monthNum));
    } else if (dueDate === undefined) {
      finalDueDate = existingData.dueDate || null;
    } else {
      finalDueDate = dueDate === "" || dueDate === null ? null : dueDate;
    }

    const finalRate = !existing.exists
      ? (hasRateInput ? Number(lateFeePerDay) : 1)
      : (hasRateInput ? Number(lateFeePerDay) : (Number(existingData.lateFeePerDay) || 0));

    const finalMax = !existing.exists
      ? (hasMaxInput ? Number(lateFeeMax) : 5)
      : (hasMaxInput ? Number(lateFeeMax) : (Number(existingData.lateFeeMax) || 0));

    const updatedMonthDef = {
      year: yearNum,
      month: monthNum,
      amount: amountNum,
      label: labelOf(yearNum, monthNum),
      dueDate: finalDueDate,
      lateFeePerDay: finalRate,
      lateFeeMax: finalMax
    };

    await monthRef.set(
      {
        ...updatedMonthDef,
        ...(existing.exists
          ? { updatedBy: email, ...(adminName ? { updatedByName: adminName } : {}), updatedAt: admin.firestore.FieldValue.serverTimestamp() }
          : { createdBy: email, ...(adminName ? { createdByName: adminName } : {}), createdAt: admin.firestore.FieldValue.serverTimestamp() })
      },
      { merge: true }
    );

    // If month price or policy was updated, update existing student records for this month
    if (existing.exists) {
      const userMonthsSnap = await db.collectionGroup("months").get();
      let batch = db.batch();
      let batchCount = 0;

      for (const docSnap of userMonthsSnap.docs) {
        if (!docSnap.ref.parent.parent) continue; // skip top-level /months/{id} doc itself
        if (docSnap.id === monthId) {
          const data = docSnap.data();
          const mPaid = typeof data.paidAmount === "number" ? data.paidAmount : (data.paid ? (data.targetAmount || data.amount || 0) : 0);
          const ledger = computeMonthLedger(updatedMonthDef, {
            ...data,
            targetAmount: amountNum,
            paid: data.paid === true && mPaid >= amountNum + (Number(data.lateFee) || 0)
          });

          batch.set(
            docSnap.ref,
            {
              targetAmount: amountNum,
              paidAmount: mPaid,
              remainingBalance: ledger.remainingBalance,
              paid: ledger.paid
            },
            { merge: true }
          );
          batchCount++;

          if (batchCount >= 450) {
            await batch.commit();
            batch = db.batch();
            batchCount = 0;
          }
        }
      }

      if (batchCount > 0) {
        await batch.commit();
      }
    }

    await markStatsCacheStale(db);

    await writeAuditLog(db, existing.exists ? "update_month" : "create_month", email, {
      monthId,
      year: yearNum,
      month: monthNum,
      amount: amountNum,
      dueDate: finalDueDate,
      lateFeePerDay: finalRate,
      lateFeeMax: finalMax
    });

    response.status(200).json({ ok: true, monthId });
  } catch (err) {
    console.error("Admin create-month failed:", err);
    response.status(500).json({ error: "Internal server error" });
  }
};

