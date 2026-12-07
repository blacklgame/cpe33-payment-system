/* ------------------------------------------------------------
   Shared helpers for the monthly-dues feature.

   A "month" is a billing period an admin creates (e.g. February
   2026, 80 baht). Its Firestore doc ID is always "YYYY-MM" (zero
   -padded month) -- e.g. "2026-02" -- so IDs sort correctly as
   plain strings and can be validated with one regex everywhere
   they're accepted from a client (create-month.js, delete-month.js,
   sign-upload.js, submit-slip.js, approve-slip.js, delete-slip.js).
------------------------------------------------------------ */

const MONTH_ID_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function isValidMonthId(monthId) {
  return typeof monthId === "string" && MONTH_ID_RE.test(monthId);
}

function monthIdOf(year, month) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

const THAI_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
];

function labelOf(year, month) {
  const name = THAI_MONTHS[month - 1] || String(month);
  return `${name} ${year}`;
}

// Computes live batch progress across all billing months using 4 bulk queries.
// Counts active cohort students from `users` (excluding terminated students in
// `payments`) and checks every student's per-month record in collectionGroup("months").
async function computeBatchProgress(db) {
  const [allMonthsSnap, usersSnap, paymentsSnap, monthlySnap] = await Promise.all([
    db.collection("months").get(),
    db.collection("users").get(),
    db.collection("payments").get(),
    db.collectionGroup("months").get()
  ]);

  const terminatedNuids = new Set();
  paymentsSnap.docs.forEach((doc) => {
    if (doc.data()?.studentStatus === "termination") {
      terminatedNuids.add(doc.id);
    }
  });

  const activeNuids = new Set();
  usersSnap.docs.forEach((doc) => {
    if (!terminatedNuids.has(doc.id)) {
      activeNuids.add(doc.id);
    }
  });

  const totalUsers = activeNuids.size;
  const monthDefById = {};
  const statsByMonth = {};

  allMonthsSnap.docs.forEach((mDoc) => {
    const data = mDoc.data() || {};
    monthDefById[mDoc.id] = data;
    statsByMonth[mDoc.id] = {
      id: mDoc.id,
      label: data.label || mDoc.id,
      year: data.year || Number(mDoc.id.split("-")[0]) || null,
      month: data.month || Number(mDoc.id.split("-")[1]) || null,
      amount: Number(data.amount) || 0,
      paidCount: 0,
      pendingCount: 0,
      partialCount: 0,
      totalUsers
    };
  });

  monthlySnap.docs.forEach((doc) => {
    const parentPayment = doc.ref.parent.parent;
    if (!parentPayment) return; // skip top-level /months/{id} definitions
    const nuid = parentPayment.id;
    if (!activeNuids.has(nuid)) return;

    const bucket = statsByMonth[doc.id];
    if (!bucket) return;

    const data = doc.data() || {};
    const mDef = monthDefById[doc.id] || {};
    const mTarget = Number(data.targetAmount || data.amount || mDef.amount || 0);
    const mPaid = typeof data.paidAmount === "number" ? data.paidAmount : (data.paid ? mTarget : 0);
    const isPaid = data.paid === true || (mTarget > 0 && mPaid >= mTarget);

    if (isPaid) {
      bucket.paidCount += 1;
    } else if (data.reviewStatus === "pending") {
      bucket.pendingCount += 1;
    } else if (mPaid > 0) {
      bucket.partialCount += 1;
    }
  });

  const months = Object.values(statsByMonth)
    .map((m) => ({
      ...m,
      unpaidCount: Math.max(0, totalUsers - m.paidCount - m.pendingCount - m.partialCount)
    }))
    .sort((a, b) => b.id.localeCompare(a.id));

  return { allMonthsSnap, months, totalUsers };
}

// Recomputes paidCount and totalUsers on every /months/{id} doc.
// Best-effort: swallows errors so aggregate failures never fail the primary action.
async function updateMonthsPaidCounts(db) {
  try {
    const { allMonthsSnap, months, totalUsers } = await computeBatchProgress(db);
    const byId = {};
    months.forEach((m) => { byId[m.id] = m; });

    const batch = db.batch();
    let dirty = 0;
    allMonthsSnap.docs.forEach((mDoc) => {
      const stats = byId[mDoc.id];
      const existing = mDoc.data() || {};
      const nextPaid = stats ? stats.paidCount : 0;
      if (existing.paidCount !== nextPaid || existing.totalUsers !== totalUsers) {
        batch.update(mDoc.ref, {
          paidCount: nextPaid,
          totalUsers
        });
        dirty += 1;
      }
    });

    if (dirty > 0) {
      await batch.commit();
    }
  } catch (aggErr) {
    console.warn("paidCount aggregate update failed (non-fatal):", aggErr.message);
  }
}

module.exports = { isValidMonthId, monthIdOf, labelOf, MONTH_ID_RE, computeBatchProgress, updateMonthsPaidCounts };
