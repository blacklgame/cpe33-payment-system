/* ------------------------------------------------------------
   Shared client-side ledger & date helpers for monthly dues.
   Mirrors api/_lib/months.js (Bangkok UTC+7 calendar dates,
   submission-frozen late fees, and safe HTML escaping).
------------------------------------------------------------ */

const DUE_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const BANGKOK_OFFSET_MS = 7 * 3600 * 1000;

export function isValidDueDate(str) {
  if (typeof str !== "string" || !DUE_DATE_RE.test(str)) return false;
  const [y, m, d] = str.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function lastDayOfMonth(year, month) {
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

export function bangkokDateStr(input = Date.now()) {
  if (typeof input === "string" && isValidDueDate(input)) return input;
  const ms = toMillis(input);
  const effectiveMs = ms !== null ? ms : Date.now();
  return new Date(effectiveMs + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

export function diffCalendarDays(fromYmd, toYmd) {
  if (!isValidDueDate(fromYmd) || !isValidDueDate(toYmd)) return 0;
  const [fy, fm, fd] = fromYmd.split("-").map(Number);
  const [ty, tm, td] = toYmd.split("-").map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

export function computeMonthLedger(monthDef, record, referenceMs = Date.now()) {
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

export function formatThaiDate(input) {
  if (input === undefined || input === null || input === "") return "";
  let dateObj = null;
  if (typeof input === "string" && isValidDueDate(input)) {
    const [y, m, d] = input.split("-").map(Number);
    dateObj = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  } else {
    const ms = toMillis(input);
    if (ms !== null) dateObj = new Date(ms);
  }
  if (!dateObj || Number.isNaN(dateObj.getTime())) return "";
  return dateObj.toLocaleDateString("th-TH", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "short",
    day: "numeric"
  });
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
