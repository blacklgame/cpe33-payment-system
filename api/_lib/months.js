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
const DUE_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const BANGKOK_OFFSET_MS = 7 * 3600 * 1000;

function isValidMonthId(monthId) {
  return typeof monthId === "string" && MONTH_ID_RE.test(monthId);
}

function isValidDueDate(str) {
  if (typeof str !== "string" || !DUE_DATE_RE.test(str)) return false;
  const [y, m, d] = str.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function lastDayOfMonth(year, month) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
}

function toMillis(input) {
  if (input === undefined || input === null) return null;
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  if (input instanceof Date) {
    const t = input.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof input.toMillis === "function") return input.toMillis();
  if (typeof input.toDate === "function") return input.toDate().getTime();
  if (typeof input === "string") {
    const parsed = Date.parse(input);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function bangkokDateStr(input = Date.now()) {
  if (typeof input === "string" && isValidDueDate(input)) return input;
  const ms = toMillis(input);
  const effectiveMs = ms !== null ? ms : Date.now();
  return new Date(effectiveMs + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

function diffCalendarDays(fromYmd, toYmd) {
  if (!isValidDueDate(fromYmd) || !isValidDueDate(toYmd)) return 0;
  const [fy, fm, fd] = fromYmd.split("-").map(Number);
  const [ty, tm, td] = toYmd.split("-").map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

function computeMonthLedger(monthDef, record, referenceMs = Date.now()) {
  const mDef = monthDef || {};
  const rec = record || {};

  const baseAmount = Number(rec.targetAmount || rec.amount || mDef.amount || 0);
  const paidAmount = typeof rec.paidAmount === "number" ? rec.paidAmount : (rec.paid ? baseAmount : 0);
  const reviewStatus = rec.reviewStatus || null;

  const dueDate = typeof mDef.dueDate === "string" && isValidDueDate(mDef.dueDate) ? mDef.dueDate : null;
  const rate = Number(mDef.lateFeePerDay) || 0;
  const maxFee = Number(mDef.lateFeeMax) || 0;
  const hasLatePolicy = !!(dueDate && rate > 0 && maxFee > 0);

  let daysLate = 0;
  let lateFee = 0;

  if (rec.paid === true) {
    lateFee = typeof rec.lateFee === "number" ? Math.max(0, rec.lateFee) : 0;
    daysLate = typeof rec.daysLate === "number"
      ? Math.max(0, rec.daysLate)
      : (rate > 0 ? Math.round(lateFee / rate) : 0);
  } else if (reviewStatus === "pending") {
    if (typeof rec.lateFeeAtSubmission === "number") {
      lateFee = Math.max(0, rec.lateFeeAtSubmission);
      daysLate = typeof rec.daysLateAtSubmission === "number"
        ? Math.max(0, rec.daysLateAtSubmission)
        : (rate > 0 ? Math.round(lateFee / rate) : 0);
    } else if (hasLatePolicy) {
      const subMs = toMillis(rec.submittedAt) ?? referenceMs;
      const subYmd = bangkokDateStr(subMs);
      daysLate = Math.max(0, diffCalendarDays(dueDate, subYmd));
      lateFee = Math.min(maxFee, daysLate * rate);
    }
  } else if (hasLatePolicy) {
    const refYmd = bangkokDateStr(referenceMs);
    daysLate = Math.max(0, diffCalendarDays(dueDate, refYmd));
    lateFee = Math.min(maxFee, daysLate * rate);
  }

  const totalDue = baseAmount + lateFee;
  const paid = !!(rec.paid === true || (totalDue > 0 && paidAmount >= totalDue));
  const remainingBalance = paid ? 0 : Math.max(0, totalDue - paidAmount);
  const isOverdue = !paid && hasLatePolicy && daysLate > 0;

  return {
    baseAmount,
    lateFee,
    daysLate,
    totalDue,
    paidAmount,
    remainingBalance,
    paid,
    reviewStatus,
    dueDate,
    isOverdue,
    hasLatePolicy
  };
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
      dueDate: typeof data.dueDate === "string" ? data.dueDate : null,
      lateFeePerDay: Number(data.lateFeePerDay) || 0,
      lateFeeMax: Number(data.lateFeeMax) || 0,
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
    const ledger = computeMonthLedger(mDef, data);

    if (ledger.paid) {
      bucket.paidCount += 1;
    } else if (ledger.reviewStatus === "pending") {
      bucket.pendingCount += 1;
    } else if (ledger.paidAmount > 0) {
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

// Marks the persistent cohort stats & events caches as stale with a single write (0 reads).
async function markStatsCacheStale(db) {
  try {
    await db.collection("settings").doc("statsMeta").set(
      { dirtyAt: Date.now() },
      { merge: true }
    );
  } catch (err) {
    console.warn("markStatsCacheStale failed (non-fatal):", err.message);
  }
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

module.exports = {
  isValidMonthId,
  isValidDueDate,
  lastDayOfMonth,
  bangkokDateStr,
  diffCalendarDays,
  computeMonthLedger,
  monthIdOf,
  labelOf,
  computeBatchProgress,
  updateMonthsPaidCounts,
  markStatsCacheStale
};
