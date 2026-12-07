/* ------------------------------------------------------------
   Admin dashboard: lists every user 1-91, shows paid/unpaid FOR
   A SELECTED MONTH, links to that month's uploaded slip, and lets
   the admin approve/reject/delete it (which also resets that
   month back to unpaid). Billing months themselves (year, month,
   amount) are managed on the separate "รายเดือน" page (months.js)
   -- this page is scoped to reviewing/approving slips against
   whichever month is picked in the dropdown at the top.

   This client-side whitelist decides whether the page renders at
   all -- it is NOT the real security boundary. The approve/reject
   /delete actions are re-checked independently on the server
   (api/admin/approve-slip.js, api/admin/delete-slip.js), which is
   the only place that actually matters for security, since
   client-side checks can always be bypassed in devtools.

   The admin email list itself lives in Firestore (see
   api/_lib/admins.js) -- every page/function calls the server to
   check it, never reads it directly from the client.
------------------------------------------------------------ */
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";
import { auth } from "./firebase-admin.js";
import { touchActivity, checkIsInactive, clearActivity } from "../auth-session.js";

const welcomeMsg = document.getElementById("welcomeMsg");
const loadingText = document.getElementById("loadingText");
const rowsContainer = document.getElementById("rowsContainer");
const logoutLink = document.getElementById("logoutLink");
const toolbar = document.getElementById("toolbar");
const pagination = document.getElementById("pagination");
const searchInput = document.getElementById("searchInput");
const searchClear = document.getElementById("searchClear");
const searchKbd = document.getElementById("searchKbd");
const searchResultsInfo = document.getElementById("searchResultsInfo");
const filterAllBtn = document.getElementById("filterAllBtn");
const pendingFilterToggle = document.getElementById("pendingFilterToggle");
const paidFilterToggle = document.getElementById("paidFilterToggle");
const partialFilterToggle = document.getElementById("partialFilterToggle");
const unpaidFilterToggle = document.getElementById("unpaidFilterToggle");
const terminationFilterToggle = document.getElementById("terminationFilterToggle");
const monthPickerRow = document.getElementById("monthPickerRow");
const monthPicker = document.getElementById("monthPicker");
const monthPickerTotal = document.getElementById("monthPickerTotal");
const fastReviewBtn = document.getElementById("fastReviewBtn");
const fastReviewBadge = document.getElementById("fastReviewBadge");

// Redesign KPI Strip, Table & Toast elements
const kpiStrip = document.getElementById("kpiStrip");
const kpiCollectedAmt = document.getElementById("kpiCollectedAmt");
const kpiCollectedSub = document.getElementById("kpiCollectedSub");
const kpiProgressFill = document.getElementById("kpiProgressFill");
const kpiPaidCount = document.getElementById("kpiPaidCount");
const kpiPaidPct = document.getElementById("kpiPaidPct");
const kpiPendingCount = document.getElementById("kpiPendingCount");
const kpiUnpaidCount = document.getElementById("kpiUnpaidCount");
const kpiPartialSub = document.getElementById("kpiPartialSub");
const kpiPaidCard = document.getElementById("kpiPaidCard");
const kpiPendingCard = document.getElementById("kpiPendingCard");
const kpiUnpaidCard = document.getElementById("kpiUnpaidCard");
const pageSizeSelect = document.getElementById("pageSizeSelect");
const tableRegion = document.getElementById("tableRegion");
const studentsTable = document.getElementById("studentsTable");
const tableSortStatus = document.getElementById("tableSortStatus");
const emptyState = document.getElementById("emptyState");
const resetFiltersBtn = document.getElementById("resetFiltersBtn");
const adminToast = document.getElementById("adminToast");

// Fast Review Modal elements
const fastReviewModal = document.getElementById("fastReviewModal");
const fastReviewClose = document.getElementById("fastReviewClose");
const fastReviewProgress = document.getElementById("fastReviewProgress");
const frRotateLeft = document.getElementById("frRotateLeft");
const frRotateRight = document.getElementById("frRotateRight");
const frZoomIn = document.getElementById("frZoomIn");
const frZoomOut = document.getElementById("frZoomOut");
const frZoomReset = document.getElementById("frZoomReset");
const frOpenTab = document.getElementById("frOpenTab");
const frSlipImg = document.getElementById("frSlipImg");
const frStudentName = document.getElementById("frStudentName");
const frStudentMeta = document.getElementById("frStudentMeta");
const frPaymentMode = document.getElementById("frPaymentMode");
const frDeclaredAmount = document.getElementById("frDeclaredAmount");
const frTargetAmount = document.getElementById("frTargetAmount");
const frAlreadyPaidRow = document.getElementById("frAlreadyPaidRow");
const frAlreadyPaid = document.getElementById("frAlreadyPaid");
const frVerifiedAmountInput = document.getElementById("frVerifiedAmountInput");
const frStatusMsg = document.getElementById("frStatusMsg");
const frApproveBtn = document.getElementById("frApproveBtn");
const frRejectBtn = document.getElementById("frRejectBtn");
const frPrevBtn = document.getElementById("frPrevBtn");
const frNextBtn = document.getElementById("frNextBtn");

let fastReviewQueue = [];
let fastReviewIndex = 0;
let fastReviewIsOpen = false;
let fastReviewRotation = 0;
let fastReviewZoom = 1;

let pageSize = "ALL"; // "ALL" | 25 | 50

let rawUsers = [];
let rawPayments = [];
let rawMonths = [];
let rawMonthlyPayments = {};

let allUsers = [];
let currentPage = 1;
let currentSearch = "";
let currentStatusFilter = "all"; // "all" | "pending" | "paid" | "partial" | "unpaid" | "termination"
let currentMonthId = null;

// Table sorting state
const thaiCollator = new Intl.Collator("th", { numeric: true, sensitivity: "base" });
const STATUS_SORT_RANK = { pending: 1, partial: 2, unpaid: 3, paid: 4, termination: 5 };
let currentSortCol = 0;
let currentSortType = "number";
let currentSortDir = "ascending";

let toastTimer = null;
function showToast(message) {
  if (!adminToast) return;
  adminToast.textContent = message;
  adminToast.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    adminToast.classList.remove("show");
    toastTimer = null;
  }, 2400);
}

let currentAdminUser = null;
let everConfirmedAdmin = false;

const ADMIN_SEEN_KEY = "cpe33_admin_seen";

function markAdminSeen() {
  try {
    localStorage.setItem(ADMIN_SEEN_KEY, "1");
  } catch {
    // Storage unavailable
  }
}

function clearAdminSeen() {
  try {
    localStorage.removeItem(ADMIN_SEEN_KEY);
  } catch {
    // no-op
  }
}

function wasAdminSeenBefore() {
  try {
    if (localStorage.getItem(ADMIN_SEEN_KEY) === "1") {
      return true;
    }
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("firebase:authUser:")) {
        const val = localStorage.getItem(key);
        if (val && val.length > 2) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

const mainContent = document.getElementById("mainContent");

async function authorizedFetch(url, body) {
  if (!currentAdminUser && auth.currentUser) {
    currentAdminUser = auth.currentUser;
  }
  if (!currentAdminUser) {
    goToLogin();
    throw new Error("Not signed in");
  }

  if (checkIsInactive()) {
    goToLogin();
    throw new Error("Session expired due to inactivity");
  }

  touchActivity();

  let idToken = await currentAdminUser.getIdToken();
  let res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify(body)
  });

  if (res.status === 401 || res.status === 403) {
    idToken = await currentAdminUser.getIdToken(true);
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify(body)
    });
  }

  return res;
}

function goToLogin() {
  stopAutoRefresh();
  clearAdminSeen();
  clearActivity();
  window.location.href = "./login.html";
}

async function handleAuthState(user) {
  if (typeof auth.authStateReady === "function") {
    await auth.authStateReady();
  }

  if (checkIsInactive()) {
    goToLogin();
    return;
  }

  if (user && user.email) {
    currentAdminUser = user;
    markAdminSeen();
    touchActivity();

    welcomeMsg.textContent = `Welcome ${user.email}`;
    mainContent.style.display = "flex";
    if (!everConfirmedAdmin) {
      loadDashboard();
    }
    return;
  }

  goToLogin();
}

onAuthStateChanged(auth, handleAuthState);

logoutLink.addEventListener("click", async (e) => {
  e.preventDefault();
  stopAutoRefresh();
  clearAdminSeen();
  clearActivity();
  await signOut(auth);
  window.location.href = "./login.html";
});

// Turns the raw {users, payments, monthlyPayments} response, scoped
// to whichever monthId is currently selected, into the flat, sorted
// array the rest of the file renders from. Pulled out on its own so
// both the initial load, the silent background refresh, and simply
// switching the month dropdown all build rows exactly the same way
// -- one place to keep in sync.
function mapUsersAndPayments(users, payments, monthlyPayments, monthId) {
  const statusByNuid = {};
  payments.forEach((p) => {
    statusByNuid[p.id] = p;
  });

  const userDocs = users.slice().sort((a, b) => a.id.localeCompare(b.id));

  return userDocs.map((userData, index) => {
    const nuid = userData.id;
    const studentMonthlyMap = monthlyPayments[nuid] || {};

    let paid = false;
    let pendingReview = false;
    let slipUrl = null;
    let slipPublicId = null;
    let amount = null;
    let targetAmount = null;
    let paidAmount = null;
    let remainingBalance = null;
    let amountPaid = null;
    let paymentMode = null;

    const monthDocs = Object.values(studentMonthlyMap);
    const pendingEntries = Object.entries(studentMonthlyMap)
      .filter(([, m]) => m && m.reviewStatus === "pending")
      .sort(([a], [b]) => a.localeCompare(b));
    const pendingEntry = pendingEntries[0] || null;
    const pendingDoc = pendingEntry ? pendingEntry[1] : null;

    if (monthId === "ALL") {
      const sumTarget = rawMonths.reduce((sum, m) => {
        const mSnap = studentMonthlyMap[m.id] || {};
        return sum + (mSnap.targetAmount || mSnap.amount || m.amount || 0);
      }, 0);

      const sumPaid = rawMonths.reduce((sum, m) => {
        const mSnap = studentMonthlyMap[m.id] || {};
        const t = mSnap.targetAmount || mSnap.amount || m.amount || 0;
        return sum + (mSnap.paidAmount || (mSnap.paid ? t : 0));
      }, 0);

      const sumRemaining = Math.max(0, sumTarget - sumPaid);

      paid = sumPaid >= sumTarget && sumTarget > 0;
      pendingReview = !!pendingDoc;
      slipUrl = pendingDoc ? pendingDoc.slipUrl : (monthDocs.find((m) => m.slipUrl)?.slipUrl || null);
      slipPublicId = pendingDoc ? pendingDoc.slipPublicId : (monthDocs.find((m) => m.slipPublicId)?.slipPublicId || null);
      amount = sumTarget;
      targetAmount = sumTarget;
      paidAmount = sumPaid;
      remainingBalance = sumRemaining;
      const pendingFallback = pendingDoc
        ? (pendingDoc.paymentMode === "all" ? (sumRemaining || sumTarget) : (pendingDoc.targetAmount || pendingDoc.amount || sumTarget))
        : null;
      amountPaid = pendingDoc ? (pendingDoc.amountPaid ?? pendingFallback) : null;
      paymentMode = pendingDoc ? pendingDoc.paymentMode : (monthDocs.find((m) => m.paymentMode)?.paymentMode || "all");

    } else {
      const monthly = studentMonthlyMap[monthId] || null;
      const mDef = rawMonths.find((m) => m.id === monthId) || {};
      const mTarget = monthly?.targetAmount || monthly?.amount || mDef.amount || 0;
      const mPaid = monthly?.paidAmount || (monthly?.paid ? mTarget : 0);

      paid = !!(monthly && (monthly.paid || (mTarget > 0 && mPaid >= mTarget)));
      pendingReview = !!(monthly && monthly.reviewStatus === "pending");

      // Strictly scope slip to THIS month when monthId is a specific month
      slipUrl = monthly?.slipUrl || null;
      slipPublicId = monthly?.slipPublicId || null;

      amount = mTarget;
      targetAmount = mTarget;
      paidAmount = mPaid;
      remainingBalance = Math.max(0, mTarget - mPaid);
      amountPaid = monthly?.amountPaid || null;
      paymentMode = monthly?.paymentMode || null;
    }

    let slipMonthId = null;
    if (monthId === "ALL") {
      if (pendingEntry) {
        slipMonthId = pendingEntry[0];
      } else {
        const firstSlipEntry = Object.entries(studentMonthlyMap)
          .filter(([, m]) => m && m.slipUrl)
          .sort(([a], [b]) => b.localeCompare(a))[0];
        if (firstSlipEntry) slipMonthId = firstSlipEntry[0];
      }
    } else {
      slipMonthId = monthId;
    }

    const override = statusByNuid[nuid] && statusByNuid[nuid].studentStatus;
    if (override === "termination") {
      paid = false;
      paidAmount = 0;
      remainingBalance = targetAmount;
    }

    let displayStatus = "unpaid";
    if (override === "termination") {
      displayStatus = "termination";
    } else if (pendingReview) {
      displayStatus = "pending";
    } else if (paid) {
      displayStatus = "paid";
    } else if (paidAmount > 0) {
      displayStatus = "partial";
    } else {
      displayStatus = "unpaid";
    }

    const studentStatus = override || (paid ? "normal" : "unpaid");

    return {
      index: index + 1,
      nuid,
      name: userData.name || "-",
      email: userData.email || "-",
      paid,
      pendingReview,
      studentStatus,
      displayStatus,
      slipUrl,
      slipPublicId,
      slipMonthId: slipMonthId || currentMonthId,
      amount,
      targetAmount,
      paidAmount,
      remainingBalance,
      amountPaid,
      paymentMode
    };
  });
}

function applyCurrentMonth() {
  const prevScrollTop = tableRegion ? tableRegion.scrollTop : 0;
  allUsers = mapUsersAndPayments(rawUsers, rawPayments, rawMonthlyPayments, currentMonthId);
  updateMonthTotal();
  updateFastReviewBtn();
  renderCurrentView();
  if (tableRegion && prevScrollTop > 0) {
    tableRegion.scrollTop = prevScrollTop;
  }
}

function updateMonthTotal() {
  if (!currentMonthId) {
    if (monthPickerTotal) monthPickerTotal.textContent = "";
    return;
  }

  const activeUsers = allUsers.filter((u) => u.displayStatus !== "termination");
  const activeTotal = activeUsers.length;
  const paidCount = activeUsers.filter((u) => u.displayStatus === "paid").length;
  const pendingCount = activeUsers.filter((u) => u.displayStatus === "pending").length;
  const partialCount = activeUsers.filter((u) => u.displayStatus === "partial").length;
  const unpaidCount = activeUsers.filter((u) => u.displayStatus === "unpaid").length;
  const totalCollected = activeUsers.reduce((sum, u) => sum + (u.paidAmount || 0), 0);
  const expectedTotal = activeUsers.reduce((sum, u) => sum + (u.targetAmount || 0), 0);

  const pctByPeople = activeTotal > 0 ? Math.round((paidCount / activeTotal) * 100) : 0;
  const pctByAmount = expectedTotal > 0
    ? Math.min(100, Math.round((totalCollected / expectedTotal) * 100))
    : pctByPeople;

  if (monthPickerTotal) {
    if (currentMonthId === "ALL") {
      monthPickerTotal.textContent = `รวมเก็บได้ทั้งหมด ฿${totalCollected.toLocaleString("th-TH")} (ชำระครบ ${paidCount}/${activeTotal} คน)`;
    } else {
      monthPickerTotal.textContent = `เก็บได้ ฿${totalCollected.toLocaleString("th-TH")} (${paidCount}/${activeTotal} คน)`;
    }
  }

  if (kpiCollectedAmt) kpiCollectedAmt.textContent = `฿${totalCollected.toLocaleString("th-TH")}`;
  if (kpiCollectedSub) {
    kpiCollectedSub.textContent = expectedTotal > 0
      ? `${paidCount} / ${activeTotal} คน · เป้า ฿${expectedTotal.toLocaleString("th-TH")} (${pctByAmount}%)`
      : `${paidCount} / ${activeTotal} คน · ${pctByPeople}%`;
  }
  if (kpiProgressFill) kpiProgressFill.style.width = `${pctByAmount}%`;
  if (kpiPaidCount) kpiPaidCount.textContent = String(paidCount);
  if (kpiPaidPct) kpiPaidPct.textContent = `${pctByPeople}% ของนิสิตทั้งหมด (${activeTotal} คน)`;
  if (kpiPendingCount) kpiPendingCount.textContent = String(pendingCount);
  if (kpiUnpaidCount) kpiUnpaidCount.textContent = String(unpaidCount + partialCount);
  if (kpiPartialSub) kpiPartialSub.textContent = `ยังไม่จ่าย ${unpaidCount} · ผ่อนจ่าย ${partialCount} คน`;

  if (kpiPaidCard) kpiPaidCard.classList.toggle("active-kpi", currentStatusFilter === "paid");
  if (kpiPendingCard) kpiPendingCard.classList.toggle("active-kpi", currentStatusFilter === "pending");
  if (kpiUnpaidCard) kpiUnpaidCard.classList.toggle("active-kpi", currentStatusFilter === "unpaid");
}

function renderMonthPicker() {
  monthPicker.innerHTML = "";

  if (rawMonths.length === 0) {
    monthPickerRow.style.display = "none";
    currentMonthId = null;
    return;
  }

  monthPickerRow.style.display = "flex";

  const allOpt = document.createElement("option");
  allOpt.value = "ALL";
  allOpt.textContent = "จ่ายทุกเดือน (รวมทุกเดือน)";
  monthPicker.appendChild(allOpt);

  rawMonths.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = `${m.label || m.id} (${Number(m.amount || 0).toLocaleString("th-TH")} บาท)`;
    monthPicker.appendChild(opt);
  });

  if (!currentMonthId || (currentMonthId !== "ALL" && !rawMonths.some((m) => m.id === currentMonthId))) {
    currentMonthId = rawMonths[0] ? rawMonths[0].id : "ALL";
  }
  monthPicker.value = currentMonthId;
}

monthPicker.addEventListener("change", () => {
  currentMonthId = monthPicker.value;
  currentPage = 1;
  applyCurrentMonth();
});

async function loadDashboard() {
  loadingText.textContent = "กำลังโหลดรายชื่อ...";
  if (kpiStrip) kpiStrip.style.display = "none";
  if (toolbar) toolbar.style.display = "none";
  if (tableRegion) tableRegion.style.display = "none";
  if (monthPickerRow) monthPickerRow.style.display = "none";
  rowsContainer.innerHTML = "";

  try {
    const res = await authorizedFetch("/api/admin/list-data", {});

    if (res.status === 401 || res.status === 403) {
      let rejectedEmail = "";
      try {
        const body = await res.json();
        if (body && body.email) rejectedEmail = body.email;
      } catch (_) { /* ignore parse errors */ }
      stopAutoRefresh();
      clearAdminSeen();
      const params = new URLSearchParams({ error: "forbidden" });
      if (rejectedEmail) params.set("email", rejectedEmail);
      window.location.href = "./login.html?" + params.toString();
      return;
    }

    if (!res.ok) {
      throw new Error("Failed to load dashboard data");
    }

    // Now that the data loaded successfully, we confirm they are an admin
    everConfirmedAdmin = true;
    markAdminSeen();
    mainContent.style.display = "flex";

    const { users, payments, months, monthlyPayments } = await res.json();

    if (users.length === 0) {
      loadingText.textContent = "ไม่พบรายชื่อผู้ใช้ (ยังไม่ได้ seed ข้อมูล users)";
      return;
    }

    if (!months || months.length === 0) {
      loadingText.textContent = "ยังไม่มีเดือนที่เปิดให้ชำระเงิน กรุณาไปที่หน้า \"รายเดือน\" เพื่อสร้างเดือนแรกก่อน";
      return;
    }

    loadingText.textContent = "";
    rawUsers = users;
    rawPayments = payments;
    rawMonths = months;
    rawMonthlyPayments = monthlyPayments || {};

    renderMonthPicker();

    if (kpiStrip) kpiStrip.style.display = "";
    if (toolbar) toolbar.style.display = "";
    if (tableRegion) tableRegion.style.display = "";
    applyCurrentMonth();

    // Data's in and rendered -- start (or keep) the background poll
    // that keeps it fresh from here on, so admins never need to hit
    // refresh again (see startAutoRefresh below).
    startAutoRefresh();
  } catch (err) {
    console.error("Failed to load dashboard:", err);
    loadingText.textContent = "โหลดข้อมูลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
  }
}

/* ------------------------------------------------------------
   Background auto-refresh: polls list-data every few seconds and
   quietly re-renders whatever view is currently on screen (same
   page number / search / pending filter / selected month), so a
   newly-submitted slip shows up in "รอตรวจสอบ" without the admin
   ever needing to reload the page. Reloading is what used to cause
   the whole re-login dance, so removing the need for it fixes both
   problems at once.

   Deliberately silent: a failed poll (flaky network, brief 401
   while a token refreshes, etc.) just gets skipped and retried on
   the next tick -- it must never redirect to login or show an
   error, since a background tick failing is not the same thing as
   the admin actually being signed out.

   Paused while an admin action (status change / approve / delete)
   is in flight, while Fast Review is open, or while editing a row
   status dropdown, so a poll can't disrupt active interactions.
------------------------------------------------------------ */
const AUTO_REFRESH_MS = 12000;
let autoRefreshTimer = null;
let actionInFlight = false;

function startAutoRefresh() {
  if (autoRefreshTimer) return; // already running
  autoRefreshTimer = setInterval(() => refreshDashboardSilently(false), AUTO_REFRESH_MS);
}

function stopAutoRefresh() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

async function refreshDashboardSilently(force = false) {
  if (!everConfirmedAdmin || !currentAdminUser) return;
  if (!force) {
    if (actionInFlight || fastReviewIsOpen) return;
    const activeEl = document.activeElement;
    if (activeEl && rowsContainer && rowsContainer.contains(activeEl) && activeEl.tagName === "SELECT") {
      return;
    }
  }

  try {
    const res = await authorizedFetch("/api/admin/list-data", {});

    // Don't bounce to login from a background tick -- a transient
    // token/network blip here doesn't mean the admin actually got
    // signed out. Just skip this cycle and try again next tick.
    if (!res.ok) return;

    const { users, payments, months, monthlyPayments } = await res.json();
    if (users.length === 0 || !months || months.length === 0) return;

    rawUsers = users;
    rawPayments = payments;
    rawMonths = months;
    rawMonthlyPayments = monthlyPayments || {};

    // Only rebuild the month <select> if the set of months (or their amounts/labels)
    // actually changed, so the admin's open dropdown doesn't flicker or close.
    const currentSignature = Array.from(monthPicker.options)
      .filter((o) => o.value !== "ALL")
      .map((o) => `${o.value}:${o.textContent}`)
      .sort()
      .join("|");
    const freshSignature = months
      .map((m) => `${m.id}:${m.label || m.id} (${Number(m.amount || 0).toLocaleString("th-TH")} บาท)`)
      .sort()
      .join("|");
    if (currentSignature !== freshSignature) {
      renderMonthPicker();
    }

    applyCurrentMonth();
  } catch (err) {
    // Silent by design -- see comment above.
    console.warn("Background refresh skipped:", err);
  }
}

async function refreshDashboardSilentlyAfterMutation() {
  return refreshDashboardSilently(true);
}

/* ------------------------------------------------------------
   Pagination + multi-token search + sorting + filtering
------------------------------------------------------------ */
function getSearchTokens() {
  return currentSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function compareUserObjects(a, b) {
  const dir = currentSortDir === "descending" ? -1 : 1;
  let cmp = 0;

  if (currentSortCol === 0) {
    cmp = a.index - b.index;
  } else if (currentSortCol === 1) {
    cmp = thaiCollator.compare(a.nuid || "", b.nuid || "");
  } else if (currentSortCol === 2) {
    cmp = thaiCollator.compare(a.name || "", b.name || "");
  } else if (currentSortCol === 3) {
    const rankA = STATUS_SORT_RANK[a.displayStatus] ?? 99;
    const rankB = STATUS_SORT_RANK[b.displayStatus] ?? 99;
    cmp = rankA - rankB;
  } else if (currentSortCol === 4) {
    cmp = (a.paidAmount || 0) - (b.paidAmount || 0);
  }

  if (cmp === 0) {
    return (a.index - b.index) * dir;
  }
  return cmp * dir;
}

function sortUserObjects(list) {
  return list.slice().sort(compareUserObjects);
}

function getFilteredUsers() {
  const tokens = getSearchTokens();
  const matched = allUsers.filter((u) => {
    const haystack = `${u.nuid} ${u.name} ${u.email}`.toLowerCase();
    const matchesTokens = tokens.every((t) => haystack.includes(t));
    if (!matchesTokens) return false;

    if (currentStatusFilter === "all") return true;
    return u.displayStatus === currentStatusFilter;
  });

  return sortUserObjects(matched);
}

function updateSortHeaderAria() {
  if (!studentsTable || !studentsTable.tHead) return;
  const headers = Array.from(studentsTable.tHead.rows[0].cells);
  headers.forEach((th, idx) => {
    if (!th.querySelector(".sort-btn")) return;
    if (idx === currentSortCol) {
      th.setAttribute("aria-sort", currentSortDir);
    } else {
      th.removeAttribute("aria-sort");
    }
  });
}

function renderPagination(filteredList) {
  if (!pagination) return;
  pagination.innerHTML = "";

  if (pageSize === "ALL" || !filteredList || filteredList.length === 0) {
    pagination.classList.add("hidden");
    return;
  }

  const numericSize = Number(pageSize) || 25;
  const pageCount = Math.max(1, Math.ceil(filteredList.length / numericSize));
  if (pageCount <= 1) {
    pagination.classList.add("hidden");
    return;
  }

  pagination.classList.remove("hidden");

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "page-btn";
  prevBtn.textContent = "◀ ก่อนหน้า";
  prevBtn.disabled = currentPage <= 1;
  prevBtn.addEventListener("click", () => {
    if (currentPage > 1) {
      currentPage -= 1;
      renderCurrentView();
    }
  });
  pagination.appendChild(prevBtn);

  for (let p = 1; p <= pageCount; p++) {
    const start = (p - 1) * numericSize;
    const pageUsers = filteredList.slice(start, start + numericSize);
    if (pageUsers.length === 0) continue;
    const firstLast3 = pageUsers[0].nuid.slice(-3);
    const lastLast3 = pageUsers[pageUsers.length - 1].nuid.slice(-3);
    const rangeLabel = firstLast3 === lastLast3 ? firstLast3 : `${firstLast3}-${lastLast3}`;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "page-btn";
    if (p === currentPage) btn.classList.add("active");
    btn.innerHTML = `<span class="page-num">หน้า ${p}</span><span class="page-range">(${rangeLabel})</span>`;
    btn.addEventListener("click", () => {
      currentPage = p;
      renderCurrentView();
    });
    pagination.appendChild(btn);
  }

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "page-btn";
  nextBtn.textContent = "ถัดไป ▶";
  nextBtn.disabled = currentPage >= pageCount;
  nextBtn.addEventListener("click", () => {
    if (currentPage < pageCount) {
      currentPage += 1;
      renderCurrentView();
    }
  });
  pagination.appendChild(nextBtn);
}

function renderCurrentView() {
  updateFilterBadges();
  updateMonthTotal();
  updateSortHeaderAria();

  const tokens = getSearchTokens();
  const filtered = getFilteredUsers();

  let visibleUsers = filtered;
  if (pageSize !== "ALL") {
    const numericSize = Number(pageSize) || 25;
    const pageCount = Math.max(1, Math.ceil(filtered.length / numericSize));
    if (currentPage > pageCount) currentPage = pageCount;
    const start = (currentPage - 1) * numericSize;
    visibleUsers = filtered.slice(start, start + numericSize);
  } else {
    currentPage = 1;
  }

  renderPagination(filtered);

  if (searchResultsInfo) {
    searchResultsInfo.style.display = "inline-flex";
    if (tokens.length > 0 || currentStatusFilter !== "all") {
      searchResultsInfo.textContent = filtered.length
        ? `พบ ${filtered.length} รายการ${visibleUsers.length < filtered.length ? ` (แสดง ${visibleUsers.length})` : ""}`
        : "ไม่พบรายการที่ตรงกับเงื่อนไข";
    } else {
      searchResultsInfo.textContent = pageSize === "ALL"
        ? `แสดงทั้งหมด ${filtered.length} คน`
        : `แสดง ${visibleUsers.length} จาก ${filtered.length} คน`;
    }
  }

  rowsContainer.innerHTML = "";
  if (visibleUsers.length === 0) {
    if (studentsTable) studentsTable.style.display = "none";
    if (emptyState) emptyState.style.display = "flex";
  } else {
    if (emptyState) emptyState.style.display = "none";
    if (studentsTable) studentsTable.style.display = "";
    const frag = document.createDocumentFragment();
    visibleUsers.forEach((u) => frag.appendChild(buildRow(u, tokens)));
    rowsContainer.appendChild(frag);
  }

  updateAdminActionBar();
}

function updateFilterBadges() {
  const pendingCount = allUsers.filter((u) => u.displayStatus === "pending").length;
  const paidCount = allUsers.filter((u) => u.displayStatus === "paid").length;
  const partialCount = allUsers.filter((u) => u.displayStatus === "partial").length;
  const unpaidCount = allUsers.filter((u) => u.displayStatus === "unpaid").length;
  const terminationCount = allUsers.filter((u) => u.displayStatus === "termination").length;

  if (filterAllBtn) {
    filterAllBtn.classList.toggle("active", currentStatusFilter === "all");
    filterAllBtn.textContent = `ทั้งหมด (${allUsers.length})`;
  }
  if (pendingFilterToggle) {
    pendingFilterToggle.textContent = `รอตรวจสอบ${pendingCount > 0 ? ` (${pendingCount})` : ""}`;
    pendingFilterToggle.classList.toggle("active", currentStatusFilter === "pending");
  }
  if (paidFilterToggle) {
    paidFilterToggle.textContent = `จ่ายแล้ว${paidCount > 0 ? ` (${paidCount})` : ""}`;
    paidFilterToggle.classList.toggle("active", currentStatusFilter === "paid");
  }
  if (partialFilterToggle) {
    partialFilterToggle.textContent = `ผ่อนจ่าย${partialCount > 0 ? ` (${partialCount})` : ""}`;
    partialFilterToggle.classList.toggle("active", currentStatusFilter === "partial");
  }
  if (unpaidFilterToggle) {
    unpaidFilterToggle.textContent = `ยังไม่จ่าย${unpaidCount > 0 ? ` (${unpaidCount})` : ""}`;
    unpaidFilterToggle.classList.toggle("active", currentStatusFilter === "unpaid");
  }
  if (terminationFilterToggle) {
    const showTerm = terminationCount > 0 || currentStatusFilter === "termination";
    terminationFilterToggle.style.display = showTerm ? "inline-flex" : "none";
    terminationFilterToggle.textContent = `พ้นสภาพ${terminationCount > 0 ? ` (${terminationCount})` : ""}`;
    terminationFilterToggle.classList.toggle("active", currentStatusFilter === "termination");
  }
}

function setStatusFilter(status, { toggle = true } = {}) {
  if (toggle && currentStatusFilter === status) {
    currentStatusFilter = "all";
  } else {
    currentStatusFilter = status;
  }
  currentPage = 1;
  renderCurrentView();
}

function sortByHeaderButton(btn, th) {
  if (!studentsTable || !th || !th.parentElement) return;
  const colIdx = Array.from(th.parentElement.children).indexOf(th);
  const nextDir = th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";

  currentSortCol = colIdx;
  currentSortType = th.dataset.type || "text";
  currentSortDir = nextDir;
  updateSortHeaderAria();

  if (pageSize === "ALL" && rowsContainer.children.length > 0) {
    const existingRows = Array.from(rowsContainer.children);
    const byNuid = new Map(allUsers.map((u) => [u.nuid, u]));
    const sortedRows = existingRows.slice().sort((rowA, rowB) => {
      const uA = byNuid.get(rowA.dataset.nuid);
      const uB = byNuid.get(rowB.dataset.nuid);
      return uA && uB ? compareUserObjects(uA, uB) : 0;
    });

    const canMoveBefore = typeof rowsContainer.moveBefore === "function";
    for (let i = sortedRows.length - 1; i >= 0; i--) {
      const node = sortedRows[i];
      const refNode = i === sortedRows.length - 1 ? null : sortedRows[i + 1];
      if (node.nextSibling !== refNode) {
        if (canMoveBefore) {
          rowsContainer.moveBefore(node, refNode);
        } else {
          rowsContainer.insertBefore(node, refNode);
        }
      }
    }
  } else {
    currentPage = 1;
    renderCurrentView();
  }

  if (tableSortStatus) {
    const labelEl = btn.querySelector("span");
    const colLabel = labelEl ? labelEl.textContent : th.textContent.trim();
    tableSortStatus.textContent = `เรียงลำดับตาม ${colLabel} (${nextDir === "ascending" ? "น้อยไปมาก" : "มากไปน้อย"})`;
  }
}

if (studentsTable) {
  studentsTable.addEventListener("command", (e) => {
    if (e.command !== "--sort" || !e.source) return;
    const th = e.source.closest("th");
    if (th) sortByHeaderButton(e.source, th);
  });

  if (!("command" in HTMLButtonElement.prototype)) {
    studentsTable.addEventListener("click", (e) => {
      const btn = e.target.closest('button.sort-btn[command="--sort"]');
      if (!btn) return;
      const th = btn.closest("th");
      if (th) sortByHeaderButton(btn, th);
    });
  }
}

if (filterAllBtn) {
  filterAllBtn.addEventListener("click", () => setStatusFilter("all", { toggle: false }));
}
if (pendingFilterToggle) {
  pendingFilterToggle.addEventListener("click", () => setStatusFilter("pending"));
}
if (paidFilterToggle) {
  paidFilterToggle.addEventListener("click", () => setStatusFilter("paid"));
}
if (partialFilterToggle) {
  partialFilterToggle.addEventListener("click", () => setStatusFilter("partial"));
}
if (unpaidFilterToggle) {
  unpaidFilterToggle.addEventListener("click", () => setStatusFilter("unpaid"));
}
if (terminationFilterToggle) {
  terminationFilterToggle.addEventListener("click", () => setStatusFilter("termination"));
}

if (kpiPaidCard) {
  kpiPaidCard.addEventListener("click", () => setStatusFilter("paid"));
}
if (kpiPendingCard) {
  kpiPendingCard.addEventListener("click", () => setStatusFilter("pending"));
}
if (kpiUnpaidCard) {
  kpiUnpaidCard.addEventListener("click", () => setStatusFilter("unpaid"));
}

if (pageSizeSelect) {
  pageSizeSelect.addEventListener("change", () => {
    pageSize = pageSizeSelect.value === "ALL" ? "ALL" : (Number(pageSizeSelect.value) || 25);
    currentPage = 1;
    renderCurrentView();
  });
}

if (resetFiltersBtn) {
  resetFiltersBtn.addEventListener("click", () => {
    searchInput.value = "";
    currentSearch = "";
    searchClear.classList.remove("show");
    if (searchKbd) searchKbd.style.display = "";
    currentStatusFilter = "all";
    currentPage = 1;
    renderCurrentView();
    searchInput.focus();
  });
}

searchInput.addEventListener("input", () => {
  currentSearch = searchInput.value;
  currentPage = 1;
  const hasVal = currentSearch.length > 0;
  searchClear.classList.toggle("show", hasVal);
  if (searchKbd) searchKbd.style.display = hasVal ? "none" : "";
  renderCurrentView();
});

searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (searchInput.value) {
      e.preventDefault();
      searchInput.value = "";
      currentSearch = "";
      currentPage = 1;
      searchClear.classList.remove("show");
      if (searchKbd) searchKbd.style.display = "";
      renderCurrentView();
    } else {
      searchInput.blur();
    }
  }
});

searchClear.addEventListener("click", () => {
  searchInput.value = "";
  currentSearch = "";
  currentPage = 1;
  searchClear.classList.remove("show");
  if (searchKbd) searchKbd.style.display = "";
  renderCurrentView();
  searchInput.focus();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
  if (fastReviewIsOpen) return;
  const active = document.activeElement;
  if (active && (
    active.tagName === "INPUT" ||
    active.tagName === "TEXTAREA" ||
    active.tagName === "SELECT" ||
    active.isContentEditable
  )) {
    return;
  }
  if (searchInput && toolbar && toolbar.style.display !== "none") {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});

const STATUS_META = {
  paid: { label: "จ่ายแล้ว", pillClass: "status-normal", rowClass: "row-paid" },
  normal: { label: "ปกติ / จ่ายแล้ว", pillClass: "status-normal", rowClass: "row-paid" },
  pending: { label: "รอตรวจสอบ", pillClass: "status-pending", rowClass: "row-pending" },
  partial: { label: "ผ่อนจ่าย", pillClass: "status-partial", rowClass: "row-partial" },
  unpaid: { label: "ยังไม่จ่าย", pillClass: "status-unpaid", rowClass: "row-unpaid" },
  termination: { label: "พ้นสภาพ", pillClass: "status-termination", rowClass: "row-termination" }
};

function appendHighlightedText(parentEl, text, tokens) {
  const str = String(text ?? "");
  if (!tokens || tokens.length === 0 || !str) {
    parentEl.textContent = str;
    return;
  }

  const lower = str.toLowerCase();
  const ranges = [];
  tokens.forEach((tok) => {
    if (!tok) return;
    let pos = 0;
    while (pos < lower.length) {
      const idx = lower.indexOf(tok, pos);
      if (idx === -1) break;
      ranges.push([idx, idx + tok.length]);
      pos = idx + tok.length;
    }
  });

  if (ranges.length === 0) {
    parentEl.textContent = str;
    return;
  }

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = ranges[i];
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1]);
    } else {
      merged.push(cur);
    }
  }

  let cursor = 0;
  merged.forEach(([start, end]) => {
    if (start > cursor) {
      parentEl.appendChild(document.createTextNode(str.slice(cursor, start)));
    }
    const mark = document.createElement("mark");
    mark.className = "search-hl";
    mark.textContent = str.slice(start, end);
    parentEl.appendChild(mark);
    cursor = end;
  });
  if (cursor < str.length) {
    parentEl.appendChild(document.createTextNode(str.slice(cursor)));
  }
}

async function copyTextWithToast(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
  showToast(successMsg);
}

function buildRow({ index, nuid, name, email, paid, pendingReview, studentStatus, displayStatus, slipUrl, slipPublicId, slipMonthId, amount, targetAmount, paidAmount, remainingBalance, amountPaid, paymentMode }, searchTokens = []) {
  const rowStatus = displayStatus || "unpaid";
  const meta = STATUS_META[rowStatus] || STATUS_META.unpaid;

  const tr = document.createElement("tr");
  tr.dataset.nuid = nuid;
  applyRowStatusClass(tr, rowStatus);
  if (pendingReview) {
    tr.classList.add("pending-review");
  }

  // 1. Index cell
  const idxTd = document.createElement("td");
  idxTd.className = "col-idx";
  idxTd.textContent = String(index);
  tr.appendChild(idxTd);

  // 2. Nu ID click-to-copy cell
  const nuidTd = document.createElement("td");
  nuidTd.className = "col-nuid";
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "nuid-copy-btn";
  copyBtn.title = `คลิกเพื่อคัดลอกรหัส ${nuid}`;
  copyBtn.setAttribute("aria-label", `คัดลอกรหัสนิสิต ${nuid}`);

  const nuidSpan = document.createElement("span");
  appendHighlightedText(nuidSpan, nuid, searchTokens);
  copyBtn.appendChild(nuidSpan);

  const copyIcon = document.createElement("span");
  copyIcon.className = "nuid-copy-icon";
  copyIcon.setAttribute("aria-hidden", "true");
  copyIcon.textContent = "📋";
  copyBtn.appendChild(copyIcon);

  copyBtn.addEventListener("click", () => {
    copyTextWithToast(nuid, `คัดลอกรหัส ${nuid} แล้ว`);
  });
  nuidTd.appendChild(copyBtn);
  tr.appendChild(nuidTd);

  // 3. Student name & email row header cell
  const studentTh = document.createElement("th");
  studentTh.scope = "row";
  studentTh.className = "cell-student";

  const cellInner = document.createElement("div");
  cellInner.className = "student-cell-inner";

  const avatar = document.createElement("div");
  avatar.className = "avatar-placeholder";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = name && name.trim() ? name.trim()[0].toUpperCase() : "?";
  cellInner.appendChild(avatar);

  const studentText = document.createElement("div");
  studentText.className = "student-text";

  const nameEl = document.createElement("div");
  nameEl.className = "user-name";
  nameEl.title = name;
  appendHighlightedText(nameEl, name, searchTokens);
  studentText.appendChild(nameEl);

  const emailEl = document.createElement("div");
  emailEl.className = "user-email";
  emailEl.title = email;
  appendHighlightedText(emailEl, email, searchTokens);
  studentText.appendChild(emailEl);

  cellInner.appendChild(studentText);
  studentTh.appendChild(cellInner);
  tr.appendChild(studentTh);

  // 4. Inline status dropdown cell
  const statusTd = document.createElement("td");
  statusTd.className = "col-status";

  const statusSelect = document.createElement("select");
  statusSelect.className = `status-pill ${meta.pillClass}`;
  statusSelect.dataset.previousValue = rowStatus;
  statusSelect.setAttribute("aria-label", `สถานะของ ${name}`);

  const selectOptions = [
    { value: "normal", label: "ปกติ / จ่ายแล้ว" },
    { value: "partial", label: "ผ่อนจ่าย (ระบุจำนวนเงิน)" },
    { value: "termination", label: "พ้นสภาพ" },
    { value: "unpaid", label: "ยังไม่จ่าย (รีเซ็ต)" }
  ];

  if (rowStatus === "pending") {
    selectOptions.unshift({ value: "pending", label: "รอตรวจสอบ" });
  }

  selectOptions.forEach((optData) => {
    const opt = document.createElement("option");
    opt.value = optData.value;
    opt.textContent = optData.label;
    if (optData.value === rowStatus || (rowStatus === "paid" && optData.value === "normal")) {
      opt.selected = true;
    }
    statusSelect.appendChild(opt);
  });

  statusSelect.addEventListener("change", () => {
    const chosen = statusSelect.value;
    if (chosen === "normal" || chosen === "partial" || chosen === "termination" || chosen === "unpaid") {
      handleStatusChange(nuid, chosen, statusSelect, tr);
    }
  });
  statusTd.appendChild(statusSelect);
  tr.appendChild(statusTd);

  // 5. Payment summary cell
  const payTd = document.createElement("td");
  payTd.className = "col-payment";

  const paySummary = document.createElement("div");
  paySummary.className = "pay-summary";

  const payMain = document.createElement("div");
  payMain.className = "pay-main";

  const paySub = document.createElement("div");
  paySub.className = "pay-sub";

  if (pendingReview && (amountPaid != null || amount != null)) {
    const modeLabel = paymentMode === "installment" ? "ผ่อนจ่าย" : (paymentMode === "all" ? "จ่ายเหมาทุกเดือน" : "จ่ายเต็ม");
    const pAmt = amountPaid != null ? amountPaid : (amount || 0);
    payMain.classList.add("is-pending");
    payMain.textContent = `รออนุมัติ ฿${Number(pAmt).toLocaleString("th-TH")}`;
    paySub.textContent = modeLabel;
    paySummary.appendChild(payMain);
    paySummary.appendChild(paySub);
  } else if (rowStatus === "termination") {
    payMain.classList.add("is-term");
    payMain.textContent = "พ้นสภาพ";
    paySub.textContent = "ไม่นับในยอดรวม";
    paySummary.appendChild(payMain);
    paySummary.appendChild(paySub);
  } else if (paidAmount != null && targetAmount != null && paidAmount > 0 && !paid) {
    const pct = targetAmount > 0 ? Math.min(100, Math.round((paidAmount / targetAmount) * 100)) : 0;
    payMain.classList.add("is-partial");
    payMain.textContent = `฿${Number(paidAmount).toLocaleString("th-TH")} / ฿${Number(targetAmount).toLocaleString("th-TH")}`;
    paySub.textContent = `${pct}% · ค้าง ฿${Number(remainingBalance || 0).toLocaleString("th-TH")}`;

    const track = document.createElement("div");
    track.className = "pay-mini-track";
    const fill = document.createElement("div");
    fill.className = "pay-mini-fill";
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    paySummary.appendChild(payMain);
    paySummary.appendChild(track);
    paySummary.appendChild(paySub);
  } else if (paid && (paidAmount != null || amount != null)) {
    const displayAmt = paidAmount ?? amount ?? 0;
    payMain.classList.add("is-paid");
    payMain.textContent = `฿${Number(displayAmt).toLocaleString("th-TH")}`;
    paySub.textContent = "ชำระครบแล้ว";
    paySummary.appendChild(payMain);
    paySummary.appendChild(paySub);
  } else {
    const targetAmt = targetAmount ?? amount ?? 0;
    payMain.classList.add("is-unpaid");
    payMain.textContent = targetAmt > 0 ? `ค้าง ฿${Number(targetAmt).toLocaleString("th-TH")}` : "ยังไม่ชำระ";
    paySummary.appendChild(payMain);
    if (targetAmt > 0) {
      paySub.textContent = "ยังไม่มีสลิป";
      paySummary.appendChild(paySub);
    }
  }

  payTd.appendChild(paySummary);
  tr.appendChild(payTd);

  // 6. Actions cell
  const actionsTd = document.createElement("td");
  actionsTd.className = "col-actions";

  const actions = document.createElement("div");
  actions.className = "card-actions";

  if (slipUrl && slipUrl.startsWith("https://")) {
    const viewLink = document.createElement("a");
    viewLink.href = slipUrl;
    viewLink.target = "_blank";
    viewLink.rel = "noopener noreferrer";
    viewLink.className = "action-btn-view";
    viewLink.textContent = "🖼 ดูสลิป";
    actions.appendChild(viewLink);

    if (pendingReview) {
      const fastBtn = document.createElement("button");
      fastBtn.type = "button";
      fastBtn.className = "action-btn-fast";
      fastBtn.title = "เปิดในโหมดตรวจสลิปด่วน";
      fastBtn.textContent = "⚡ ตรวจ";
      fastBtn.addEventListener("click", () => {
        openFastReviewForUser(nuid, slipMonthId);
      });
      actions.appendChild(fastBtn);

      const approveBtn = document.createElement("button");
      approveBtn.type = "button";
      approveBtn.className = "action-btn-approve";
      approveBtn.textContent = "✅ อนุมัติ";
      approveBtn.addEventListener("click", () => {
        const declaredAmount = amountPaid != null ? amountPaid : (amount || 0);
        handleApprove(nuid, approveBtn, declaredAmount, slipMonthId);
      });
      actions.appendChild(approveBtn);

      const rejectBtn = document.createElement("button");
      rejectBtn.type = "button";
      rejectBtn.className = "action-btn-delete";
      rejectBtn.title = "ปฏิเสธสลิป";
      rejectBtn.setAttribute("aria-label", `ปฏิเสธสลิปของ ${nuid}`);
      rejectBtn.textContent = "❌";
      rejectBtn.addEventListener("click", () => {
        handleReject(nuid, slipPublicId, rejectBtn, slipMonthId);
      });
      actions.appendChild(rejectBtn);
    } else {
      if (paidAmount != null && paidAmount > 0 && !paid) {
        const markPaidBtn = document.createElement("button");
        markPaidBtn.type = "button";
        markPaidBtn.className = "action-btn-approve";
        markPaidBtn.textContent = "✓ จ่ายครบ";
        markPaidBtn.addEventListener("click", () => {
          handleStatusChange(nuid, "normal", statusSelect, tr);
        });
        actions.appendChild(markPaidBtn);
      }

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "action-btn-delete";
      deleteBtn.textContent = "🗑 รีเซ็ต";
      deleteBtn.addEventListener("click", () => {
        handleDelete(nuid, slipPublicId, deleteBtn, slipMonthId);
      });
      actions.appendChild(deleteBtn);
    }
  } else if (rowStatus === "termination") {
    const termSpan = document.createElement("span");
    termSpan.className = "action-no-slip";
    termSpan.textContent = "พ้นสภาพ";
    actions.appendChild(termSpan);
  } else if (paidAmount != null && paidAmount > 0 && !paid) {
    const markPaidBtn = document.createElement("button");
    markPaidBtn.type = "button";
    markPaidBtn.className = "action-btn-approve";
    markPaidBtn.textContent = "✓ จ่ายครบ";
    markPaidBtn.addEventListener("click", () => {
      handleStatusChange(nuid, "normal", statusSelect, tr);
    });
    actions.appendChild(markPaidBtn);

    const editPartialBtn = document.createElement("button");
    editPartialBtn.type = "button";
    editPartialBtn.className = "action-btn-edit-partial";
    editPartialBtn.textContent = "✏️ แก้ไขยอด";
    editPartialBtn.addEventListener("click", () => {
      handleStatusChange(nuid, "partial", statusSelect, tr);
    });
    actions.appendChild(editPartialBtn);

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "action-btn-delete";
    resetBtn.textContent = "🔄 รีเซ็ต";
    resetBtn.addEventListener("click", () => {
      handleStatusChange(nuid, "unpaid", statusSelect, tr);
    });
    actions.appendChild(resetBtn);
  } else if (paid) {
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "action-btn-delete";
    resetBtn.textContent = "🔄 รีเซ็ต";
    resetBtn.title = "รีเซ็ตเป็นยังไม่จ่าย";
    resetBtn.addEventListener("click", () => {
      handleStatusChange(nuid, "unpaid", statusSelect, tr);
    });
    actions.appendChild(resetBtn);
  } else {
    const quickPaidBtn = document.createElement("button");
    quickPaidBtn.type = "button";
    quickPaidBtn.className = "action-btn-approve";
    quickPaidBtn.textContent = "✓ จ่ายแล้ว";
    quickPaidBtn.addEventListener("click", () => {
      handleStatusChange(nuid, "normal", statusSelect, tr);
    });
    actions.appendChild(quickPaidBtn);

    const quickPartialBtn = document.createElement("button");
    quickPartialBtn.type = "button";
    quickPartialBtn.className = "action-btn-edit-partial";
    quickPartialBtn.textContent = "ผ่อนจ่าย";
    quickPartialBtn.addEventListener("click", () => {
      handleStatusChange(nuid, "partial", statusSelect, tr);
    });
    actions.appendChild(quickPartialBtn);
  }

  actionsTd.appendChild(actions);
  tr.appendChild(actionsTd);
  return tr;
}

function applyRowStatusClass(rowEl, studentStatus) {
  Object.values(STATUS_META).forEach((meta) => rowEl.classList.remove(meta.rowClass));
  const meta = STATUS_META[studentStatus] || STATUS_META.unpaid;
  rowEl.classList.add(meta.rowClass);
}

async function handleStatusChange(nuid, newStatus, selectEl, rowEl) {
  if (actionInFlight) return;
  const previousValue = selectEl.dataset.previousValue;
  let paidAmount = null;

  if (newStatus === "partial") {
    const input = window.prompt("กรอกจำนวนเงินที่ผ่อนชำระ (บาท):", "");
    if (input === null) {
      selectEl.value = previousValue;
      return;
    }
    paidAmount = Number(input.trim());
    if (!Number.isFinite(paidAmount) || paidAmount < 0) {
      alert("กรุณากรอกจำนวนเงินให้ถูกต้อง");
      selectEl.value = previousValue;
      return;
    }
  }

  selectEl.disabled = true;
  actionInFlight = true;

  try {
    const payload = {
      nuid,
      status: newStatus,
      monthId: currentMonthId,
      confirm: true
    };
    if (newStatus === "partial") {
      payload.paidAmount = paidAmount;
    }

    const res = await authorizedFetch("/api/admin/set-status", payload);

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Status update failed");
    }

    selectEl.className = `status-pill ${STATUS_META[newStatus].pillClass}`;
    selectEl.dataset.previousValue = newStatus;
    if (rowEl) applyRowStatusClass(rowEl, newStatus);

    if (newStatus === "partial") {
      showToast(`บันทึกยอดผ่อน ${nuid}: ฿${paidAmount.toLocaleString("th-TH")}`);
    } else if (newStatus === "normal") {
      showToast(`บันทึก ${nuid} เป็น "จ่ายแล้ว"`);
    } else if (newStatus === "termination") {
      showToast(`อัปเดต ${nuid} เป็น "พ้นสภาพ"`);
    } else {
      showToast(`รีเซ็ตสถานะ ${nuid} เป็น "ยังไม่จ่าย"`);
    }

    await refreshDashboardSilentlyAfterMutation();
  } catch (err) {
    console.error("Status update failed:", err);
    alert("เปลี่ยนสถานะไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
    selectEl.value = previousValue;
  } finally {
    selectEl.disabled = false;
    actionInFlight = false;
  }
}

async function handleApprove(nuid, triggerEl, declaredAmount, targetMonthId) {
  if (actionInFlight) return;
  const declaredDisplay = Number(declaredAmount || 0).toLocaleString("th-TH");
  const raw = window.prompt(
    `อนุมัติสลิปของรหัสนิสิต ${nuid}\n\nนิสิตแจ้งจำนวนเงิน: ${declaredDisplay} บาท\n\nกรุณากรอกจำนวนเงินที่ตรวจสอบแล้วจากสลิปจริง (บาท):`,
    declaredAmount != null ? String(declaredAmount) : ""
  );

  if (raw === null) return; // admin cancelled

  const verifiedAmount = Number(raw.trim());
  if (!Number.isFinite(verifiedAmount) || verifiedAmount <= 0) {
    alert("กรุณากรอกจำนวนเงินที่ถูกต้อง (ตัวเลขมากกว่า 0)");
    return;
  }

  const originalText = triggerEl.textContent;
  triggerEl.textContent = "กำลังอนุมัติ...";
  if ("disabled" in triggerEl) triggerEl.disabled = true;
  actionInFlight = true;

  try {
    const res = await authorizedFetch("/api/admin/approve-slip", {
      nuid,
      monthId: targetMonthId || currentMonthId,
      verifiedAmount
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Approve failed");
    }

    showToast(`อนุมัติสลิป ${nuid} (฿${verifiedAmount.toLocaleString("th-TH")}) แล้ว`);
    await refreshDashboardSilentlyAfterMutation();
  } catch (err) {
    console.error("Approve failed:", err);
    alert("อนุมัติไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
    triggerEl.textContent = originalText;
  } finally {
    if ("disabled" in triggerEl) triggerEl.disabled = false;
    actionInFlight = false;
  }
}


async function handleReject(nuid, slipPublicId, triggerEl, targetMonthId) {
  if (actionInFlight) return;
  const confirmed = window.confirm(
    `ยืนยันปฏิเสธสลิปของรหัสนิสิต ${nuid}?\nสลิปจะถูกลบและสถานะจะเปลี่ยนเป็น "สลิปถูกปฏิเสธ" สำหรับเดือนนี้\nนิสิตจะสามารถอัปโหลดสลิปใหม่สำหรับเดือนนี้ได้อีกครั้ง`
  );
  if (!confirmed) return;

  const originalText = triggerEl.textContent;
  triggerEl.textContent = "กำลังปฏิเสธ...";
  if ("disabled" in triggerEl) triggerEl.disabled = true;
  actionInFlight = true;

  try {
    const res = await authorizedFetch("/api/admin/delete-slip", {
      nuid,
      monthId: targetMonthId || currentMonthId,
      slipPublicId,
      confirm: true
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Reject failed");
    }

    showToast(`ปฏิเสธสลิป ${nuid} แล้ว`);
    await refreshDashboardSilentlyAfterMutation();
  } catch (err) {
    console.error("Reject failed:", err);
    alert("ปฏิเสธไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
    triggerEl.textContent = originalText;
  } finally {
    if ("disabled" in triggerEl) triggerEl.disabled = false;
    actionInFlight = false;
  }
}

async function handleDelete(nuid, slipPublicId, triggerEl, targetMonthId) {
  if (actionInFlight) return;
  const confirmed = window.confirm(
    `ยืนยันลบสลิปของรหัสนิสิต ${nuid}?\nระบบจะเปลี่ยนสถานะกลับเป็น "ยังไม่จ่าย" สำหรับเดือนนี้ด้วย`
  );
  if (!confirmed) return;

  const originalText = triggerEl.textContent;
  triggerEl.textContent = "กำลังลบ...";
  if ("disabled" in triggerEl) triggerEl.disabled = true;
  actionInFlight = true;

  try {
    const res = await authorizedFetch("/api/admin/delete-slip", {
      nuid,
      monthId: targetMonthId || currentMonthId,
      slipPublicId,
      confirm: true
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Delete failed");
    }

    showToast(`รีเซ็ตสลิป ${nuid} แล้ว`);
    await refreshDashboardSilentlyAfterMutation();
  } catch (err) {
    console.error("Delete failed:", err);
    alert("ลบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
    triggerEl.textContent = originalText;
  } finally {
    if ("disabled" in triggerEl) triggerEl.disabled = false;
    actionInFlight = false;
  }
}

/* ------------------------------------------------------------
   Fast Review Mode (โหมดตรวจสลิปด่วน)
   Permits rapid sequential review of all pending payment slips
   with keyboard shortcuts, zoom/rotate, and direct verification.
------------------------------------------------------------ */

function getPendingReviewItems() {
  if (currentMonthId !== "ALL") {
    return allUsers.filter(
      (u) => u.displayStatus !== "termination" && u.pendingReview && u.slipUrl && u.slipUrl.startsWith("https://")
    );
  }

  // In "ALL" mode, collect every individual pending slip across all months
  // so a student with multiple pending slips gets each slip reviewed.
  const statusByNuid = {};
  rawPayments.forEach((p) => { statusByNuid[p.id] = p; });

  const monthById = {};
  rawMonths.forEach((m) => { monthById[m.id] = m; });

  const items = [];
  const sortedUsers = rawUsers.slice().sort((a, b) => a.id.localeCompare(b.id));

  sortedUsers.forEach((userData) => {
    const nuid = userData.id;
    if (statusByNuid[nuid] && statusByNuid[nuid].studentStatus === "termination") {
      return;
    }

    const studentMonthlyMap = rawMonthlyPayments[nuid] || {};
    const totalRemainingAll = rawMonths.reduce((sum, m) => {
      const snap = studentMonthlyMap[m.id] || {};
      const t = snap.targetAmount || snap.amount || m.amount || 0;
      const p = snap.paidAmount || (snap.paid ? t : 0);
      return sum + Math.max(0, t - p);
    }, 0);

    const pendingEntries = Object.entries(studentMonthlyMap)
      .filter(([, mSnap]) => mSnap && mSnap.reviewStatus === "pending" && mSnap.slipUrl && mSnap.slipUrl.startsWith("https://"))
      .sort(([a], [b]) => a.localeCompare(b));

    pendingEntries.forEach(([mId, mSnap]) => {
      const mDef = monthById[mId] || {};
      const mTarget = mSnap.targetAmount || mSnap.amount || mDef.amount || 0;
      const mPaid = mSnap.paidAmount || (mSnap.paid ? mTarget : 0);
      const mRemaining = Math.max(0, mTarget - mPaid);
      const isAllMode = mSnap.paymentMode === "all";

      items.push({
        nuid,
        name: userData.name || "-",
        email: userData.email || "-",
        pendingReview: true,
        slipUrl: mSnap.slipUrl,
        slipPublicId: mSnap.slipPublicId || null,
        slipMonthId: mId,
        amount: isAllMode ? totalRemainingAll : mTarget,
        targetAmount: isAllMode ? totalRemainingAll : mTarget,
        paidAmount: isAllMode ? 0 : mPaid,
        remainingBalance: isAllMode ? totalRemainingAll : mRemaining,
        amountPaid: mSnap.amountPaid ?? (isAllMode ? totalRemainingAll : mRemaining || mTarget),
        paymentMode: mSnap.paymentMode || "full"
      });
    });
  });

  return items;
}

function updateFastReviewBtn() {
  if (!fastReviewBtn || !fastReviewBadge) return;
  const pending = getPendingReviewItems();
  if (pending.length > 0) {
    fastReviewBtn.style.display = "inline-flex";
    fastReviewBadge.textContent = pending.length;
  } else {
    fastReviewBtn.style.display = "none";
    fastReviewBadge.textContent = "0";
    if (fastReviewIsOpen) {
      closeFastReview();
    }
  }
}

function openFastReviewForUser(nuid, slipMonthId) {
  const pending = getPendingReviewItems();
  if (pending.length === 0) {
    showToast("ไม่มีสลิปที่รอตรวจสอบในขณะนี้");
    return;
  }
  let idx = pending.findIndex(
    (item) => item.nuid === nuid && (!slipMonthId || item.slipMonthId === slipMonthId)
  );
  if (idx === -1) {
    idx = pending.findIndex((item) => item.nuid === nuid);
  }
  openFastReview(idx >= 0 ? idx : 0);
}

function openFastReview(startIndex = 0) {
  const pending = getPendingReviewItems();
  if (pending.length === 0) {
    alert("ไม่มีสลิปที่รอตรวจสอบในขณะนี้");
    return;
  }

  fastReviewQueue = pending;
  fastReviewIndex = Math.max(0, Math.min(startIndex, fastReviewQueue.length - 1));
  fastReviewIsOpen = true;
  fastReviewModal.classList.add("show");
  document.body.style.overflow = "hidden";
  renderFastReviewItem();
}

function closeFastReview() {
  fastReviewIsOpen = false;
  if (fastReviewModal) {
    fastReviewModal.classList.remove("show");
  }
  document.body.style.overflow = "";
  refreshDashboardSilently().catch(() => {});
}

function updateFastReviewTransform() {
  if (frSlipImg) {
    frSlipImg.style.transform = `rotate(${fastReviewRotation}deg) scale(${fastReviewZoom})`;
  }
}

if (frSlipImg) {
  frSlipImg.addEventListener("load", () => frSlipImg.classList.remove("loading"));
  frSlipImg.addEventListener("error", () => frSlipImg.classList.remove("loading"));
}

function renderFastReviewItem() {
  if (!fastReviewIsOpen) return;
  if (fastReviewQueue.length === 0 || fastReviewIndex >= fastReviewQueue.length) {
    closeFastReview();
    return;
  }

  const item = fastReviewQueue[fastReviewIndex];
  fastReviewRotation = 0;
  fastReviewZoom = 1;
  updateFastReviewTransform();

  fastReviewProgress.textContent = `รายการที่ ${fastReviewIndex + 1} จาก ${fastReviewQueue.length}`;

  if (frSlipImg.src !== item.slipUrl) {
    frSlipImg.classList.add("loading");
    frSlipImg.src = item.slipUrl;
  }
  frOpenTab.href = item.slipUrl;

  frStudentName.textContent = `${item.nuid} - ${item.name}`;

  const slipMId = item.slipMonthId || currentMonthId;
  const slipMonthObj = rawMonths.find((m) => m.id === slipMId);
  const monthLabel = slipMonthObj ? (slipMonthObj.label || slipMonthObj.id) : (slipMId === "ALL" ? "รวมทุกเดือน" : slipMId);
  frStudentMeta.textContent = `รหัสนิสิต: ${item.nuid} · เดือน: ${monthLabel} · อีเมล: ${item.email || "-"}`;

  const modeLabel = item.paymentMode === "installment" ? "ผ่อนชำระ" : (item.paymentMode === "all" ? "จ่ายเหมาทุกเดือน" : "จ่ายเต็มจำนวน");
  frPaymentMode.textContent = modeLabel;

  const declaredAmt = item.amountPaid != null ? item.amountPaid : (item.amount || 0);
  frDeclaredAmount.textContent = `฿ ${Number(declaredAmt).toLocaleString("th-TH", { minimumFractionDigits: 2 })}`;

  const targetAmt = item.targetAmount != null ? item.targetAmount : (item.amount || 0);
  frTargetAmount.textContent = `฿ ${Number(targetAmt).toLocaleString("th-TH", { minimumFractionDigits: 2 })}`;

  if (frAlreadyPaidRow && frAlreadyPaid) {
    if (item.paidAmount != null && item.paidAmount > 0) {
      frAlreadyPaidRow.style.display = "flex";
      frAlreadyPaid.textContent = `฿ ${Number(item.paidAmount).toLocaleString("th-TH", { minimumFractionDigits: 2 })} / คงเหลือ ฿ ${Number(item.remainingBalance || 0).toLocaleString("th-TH", { minimumFractionDigits: 2 })}`;
    } else {
      frAlreadyPaidRow.style.display = "none";
    }
  }

  frVerifiedAmountInput.value = declaredAmt > 0 ? declaredAmt : (targetAmt > 0 ? targetAmt : "");
  frStatusMsg.textContent = "";
  frStatusMsg.style.color = "var(--text-dim)";

  frPrevBtn.disabled = fastReviewIndex <= 0;
  frNextBtn.disabled = fastReviewIndex >= fastReviewQueue.length - 1;
  frApproveBtn.disabled = false;
  frRejectBtn.disabled = false;

  const isPointerDevice = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (isPointerDevice) {
    setTimeout(() => {
      if (fastReviewIsOpen && frVerifiedAmountInput) {
        frVerifiedAmountInput.focus();
        frVerifiedAmountInput.select();
      }
    }, 50);
  }
}

async function approveFastReviewCurrent() {
  if (actionInFlight || !fastReviewIsOpen) return;
  const item = fastReviewQueue[fastReviewIndex];
  if (!item) return;

  const rawVal = frVerifiedAmountInput.value.trim();
  const verifiedAmount = Number(rawVal);
  if (!Number.isFinite(verifiedAmount) || verifiedAmount <= 0) {
    frStatusMsg.textContent = "⚠️ กรุณากรอกจำนวนเงินที่ถูกต้อง (ตัวเลขมากกว่า 0)";
    frStatusMsg.style.color = "var(--danger)";
    frVerifiedAmountInput.focus();
    return;
  }

  frApproveBtn.disabled = true;
  frRejectBtn.disabled = true;
  frPrevBtn.disabled = true;
  frNextBtn.disabled = true;
  frStatusMsg.textContent = "⏳ กำลังบันทึกการอนุมัติ...";
  frStatusMsg.style.color = "var(--accent-2)";
  actionInFlight = true;

  try {
    const targetMonthId = item.slipMonthId || currentMonthId;
    const res = await authorizedFetch("/api/admin/approve-slip", {
      nuid: item.nuid,
      monthId: targetMonthId,
      verifiedAmount
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Approve failed");
    }

    // Clear in-flight lock BEFORE refreshing so refreshDashboardSilently() actually runs
    actionInFlight = false;

    // Success: remove approved item from queue
    fastReviewQueue.splice(fastReviewIndex, 1);

    if (fastReviewQueue.length === 0) {
      closeFastReview();
      alert("🎉 ตรวจและอนุมัติสลิปครบทุกรายการแล้ว!");
    } else {
      if (fastReviewIndex >= fastReviewQueue.length) {
        fastReviewIndex = 0;
      }
      renderFastReviewItem();
      refreshDashboardSilently().catch(() => {});
    }
  } catch (err) {
    console.error("Fast Review Approve failed:", err);
    frStatusMsg.textContent = "❌ อนุมัติไม่สำเร็จ: " + (err.message || "เกิดข้อผิดพลาด");
    frStatusMsg.style.color = "var(--danger)";
    frApproveBtn.disabled = false;
    frRejectBtn.disabled = false;
    frPrevBtn.disabled = fastReviewIndex <= 0;
    frNextBtn.disabled = fastReviewIndex >= fastReviewQueue.length - 1;
  } finally {
    actionInFlight = false;
  }
}

async function rejectFastReviewCurrent() {
  if (actionInFlight || !fastReviewIsOpen) return;
  const item = fastReviewQueue[fastReviewIndex];
  if (!item) return;

  const confirmed = window.confirm(
    `ยืนยันปฏิเสธสลิปของรหัสนิสิต ${item.nuid} (${item.name})?\nสลิปจะถูกลบและนิสิตจะสามารถอัปโหลดใหม่ได้`
  );
  if (!confirmed) return;

  frApproveBtn.disabled = true;
  frRejectBtn.disabled = true;
  frPrevBtn.disabled = true;
  frNextBtn.disabled = true;
  frStatusMsg.textContent = "⏳ กำลังปฏิเสธสลิป...";
  frStatusMsg.style.color = "var(--danger)";
  actionInFlight = true;

  try {
    const targetMonthId = item.slipMonthId || currentMonthId;
    const res = await authorizedFetch("/api/admin/delete-slip", {
      nuid: item.nuid,
      monthId: targetMonthId,
      slipPublicId: item.slipPublicId,
      confirm: true
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Reject failed");
    }

    // Clear in-flight lock BEFORE refreshing so refreshDashboardSilently() actually runs
    actionInFlight = false;

    // Success: remove from queue
    fastReviewQueue.splice(fastReviewIndex, 1);

    if (fastReviewQueue.length === 0) {
      closeFastReview();
      alert("ตรวจสลิปครบทุกรายการแล้ว");
    } else {
      if (fastReviewIndex >= fastReviewQueue.length) {
        fastReviewIndex = 0;
      }
      renderFastReviewItem();
      refreshDashboardSilently().catch(() => {});
    }
  } catch (err) {
    console.error("Fast Review Reject failed:", err);
    frStatusMsg.textContent = "❌ ปฏิเสธไม่สำเร็จ: " + (err.message || "เกิดข้อผิดพลาด");
    frStatusMsg.style.color = "var(--danger)";
    frApproveBtn.disabled = false;
    frRejectBtn.disabled = false;
    frPrevBtn.disabled = fastReviewIndex <= 0;
    frNextBtn.disabled = fastReviewIndex >= fastReviewQueue.length - 1;
  } finally {
    actionInFlight = false;
  }
}

// Event Listeners for Fast Review Controls
if (fastReviewBtn) {
  fastReviewBtn.addEventListener("click", () => openFastReview(0));
}

if (fastReviewClose) {
  fastReviewClose.addEventListener("click", closeFastReview);
}

if (fastReviewModal) {
  fastReviewModal.addEventListener("click", (e) => {
    if (e.target === fastReviewModal) {
      closeFastReview();
    }
  });
}

if (frRotateLeft) {
  frRotateLeft.addEventListener("click", () => {
    fastReviewRotation = (fastReviewRotation - 90) % 360;
    updateFastReviewTransform();
  });
}

if (frRotateRight) {
  frRotateRight.addEventListener("click", () => {
    fastReviewRotation = (fastReviewRotation + 90) % 360;
    updateFastReviewTransform();
  });
}

if (frZoomIn) {
  frZoomIn.addEventListener("click", () => {
    fastReviewZoom = Math.min(3, +(fastReviewZoom + 0.25).toFixed(2));
    updateFastReviewTransform();
  });
}

if (frZoomOut) {
  frZoomOut.addEventListener("click", () => {
    fastReviewZoom = Math.max(0.5, +(fastReviewZoom - 0.25).toFixed(2));
    updateFastReviewTransform();
  });
}

if (frZoomReset) {
  frZoomReset.addEventListener("click", () => {
    fastReviewZoom = 1;
    fastReviewRotation = 0;
    updateFastReviewTransform();
  });
}

if (frPrevBtn) {
  frPrevBtn.addEventListener("click", () => {
    if (fastReviewIndex > 0) {
      fastReviewIndex--;
      renderFastReviewItem();
    }
  });
}

if (frNextBtn) {
  frNextBtn.addEventListener("click", () => {
    if (fastReviewIndex < fastReviewQueue.length - 1) {
      fastReviewIndex++;
      renderFastReviewItem();
    }
  });
}

if (frApproveBtn) {
  frApproveBtn.addEventListener("click", approveFastReviewCurrent);
}

if (frRejectBtn) {
  frRejectBtn.addEventListener("click", rejectFastReviewCurrent);
}

// Global Keyboard Shortcuts for Fast Review Mode
window.addEventListener("keydown", (e) => {
  if (!fastReviewIsOpen) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === "Escape") {
    e.preventDefault();
    closeFastReview();
    return;
  }

  const activeEl = document.activeElement;
  const isInputFocused = activeEl === frVerifiedAmountInput;
  const isOtherInteractiveFocused =
    activeEl &&
    activeEl !== frVerifiedAmountInput &&
    activeEl !== frApproveBtn &&
    (activeEl.tagName === "BUTTON" || activeEl.tagName === "A");

  if (e.key === "Enter" && !isOtherInteractiveFocused) {
    e.preventDefault();
    approveFastReviewCurrent();
    return;
  }

  if (e.key === "Delete" && !isInputFocused) {
    e.preventDefault();
    rejectFastReviewCurrent();
    return;
  }

  if (e.key === "ArrowLeft" && !isInputFocused) {
    e.preventDefault();
    if (fastReviewIndex > 0) {
      fastReviewIndex--;
      renderFastReviewItem();
    }
    return;
  }

  if (e.key === "ArrowRight" && !isInputFocused) {
    e.preventDefault();
    if (fastReviewIndex < fastReviewQueue.length - 1) {
      fastReviewIndex++;
      renderFastReviewItem();
    }
    return;
  }

  if (e.key === "r" || e.key === "R") {
    e.preventDefault();
    fastReviewRotation = (fastReviewRotation + 90) % 360;
    updateFastReviewTransform();
    return;
  }
});

/* ------------------------------------------------------------
   Admin Action Bar: Export CSV + Copy Unpaid List
   Both are 100% client-side — no extra API calls or Serverless
   Functions consumed.
------------------------------------------------------------ */

const adminActionBar = document.getElementById("adminActionBar");
const exportCsvBtn   = document.getElementById("exportCsvBtn");
const copyUnpaidBtn  = document.getElementById("copyUnpaidBtn");

// Show/hide the action bar whenever the view re-renders
function updateAdminActionBar() {
  if (!adminActionBar) return;

  const hasData = allUsers.length > 0;
  adminActionBar.style.display = hasData ? "flex" : "none";

  // Show "Copy Unpaid" whenever there are unpaid students in the active month view
  if (copyUnpaidBtn) {
    const unpaidUsers = allUsers.filter((u) => u.displayStatus === "unpaid");
    copyUnpaidBtn.style.display = unpaidUsers.length > 0 ? "inline-flex" : "none";
    const label = `📋 คัดลอกค้างชำระ (${unpaidUsers.length})`;
    copyUnpaidBtn.dataset.defaultLabel = label;
    if (!copyUnpaidBtn.classList.contains("copied")) {
      copyUnpaidBtn.textContent = label;
    }
  }
}

// ── Export CSV ────────────────────────────────────────────────
function exportDashboardCsv() {
  if (allUsers.length === 0) return;

  const curMonthObj = rawMonths.find((m) => m.id === currentMonthId);
  const monthLabel = currentMonthId === "ALL"
    ? "รวมทุกเดือน"
    : (curMonthObj ? (curMonthObj.label || curMonthObj.id) : currentMonthId || "ทั้งหมด");

  const headers = ["ลำดับ", "รหัสนิสิต", "ชื่อ-สกุล", "อีเมล", "สถานะ", "เป้าหมาย (บาท)", "ชำระแล้ว (บาท)", "คงเหลือ (บาท)"];

  const STATUS_TH = {
    paid: "จ่ายแล้ว",
    pending: "รอตรวจสอบ",
    partial: "ผ่อนจ่าย",
    unpaid: "ยังไม่จ่าย",
    termination: "พ้นสภาพ",
    normal: "ปกติ"
  };

  const rows = allUsers.map((u) => [
    u.index,
    u.nuid,
    u.name,
    u.email,
    STATUS_TH[u.displayStatus] || u.displayStatus,
    u.targetAmount != null ? u.targetAmount : "",
    u.paidAmount  != null ? u.paidAmount  : "",
    u.remainingBalance != null ? u.remainingBalance : ""
  ]);

  const csvContent = [headers, ...rows]
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
    .join("\n");

  const bom = "\uFEFF"; // UTF-8 BOM so Excel opens Thai text correctly
  const blob = new Blob([bom + csvContent], { type: "text/csv;charset=utf-8;" });
  const url  = URL.createObjectURL(blob);

  const dateStr = new Date().toLocaleDateString("th-TH", { year: "numeric", month: "2-digit", day: "2-digit" }).replace(/\//g, "-");
  const fileName = `CPE33_dues_${monthLabel}_${dateStr}.csv`;

  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

if (exportCsvBtn) {
  let exportCsvTimer = null;
  const exportCsvOrigText = exportCsvBtn.textContent.trim();
  exportCsvBtn.addEventListener("click", () => {
    exportDashboardCsv();

    // Brief visual feedback
    if (exportCsvTimer) clearTimeout(exportCsvTimer);
    exportCsvBtn.textContent = "✅ ดาวน์โหลดแล้ว";
    exportCsvBtn.classList.add("copied");
    exportCsvTimer = setTimeout(() => {
      exportCsvBtn.textContent = exportCsvOrigText;
      exportCsvBtn.classList.remove("copied");
      exportCsvTimer = null;
    }, 2000);
  });
}

// ── Copy Unpaid List ──────────────────────────────────────────
function buildUnpaidMessage() {
  const unpaidUsers = allUsers.filter((u) => u.displayStatus === "unpaid");
  if (unpaidUsers.length === 0) return "";

  const curMonthObj = rawMonths.find((m) => m.id === currentMonthId);
  const monthLabel = currentMonthId === "ALL"
    ? "รวมทุกเดือน"
    : (curMonthObj ? (curMonthObj.label || curMonthObj.id) : currentMonthId || "");
  const amount = currentMonthId !== "ALL" && curMonthObj
    ? `${Number(curMonthObj.amount || 0).toLocaleString("th-TH")} บาท`
    : "";

  const siteUrl = window.location.origin;

  const lines = [
    `📢 แจ้งเตือนค่าสาขา CPE33 ประจำ${monthLabel}`,
    amount ? `ยอดค้างชำระ ${amount} นิสิตที่ยังไม่ได้ส่งสลิป:` : `นิสิตที่ยังไม่ได้ส่งสลิป:`,
    ...unpaidUsers.map((u) => `- ${u.nuid} (${u.name})`),
    ``,
    `ชำระได้ที่: ${siteUrl}/logined/`
  ];

  return lines.join("\n");
}

if (copyUnpaidBtn) {
  let copyUnpaidTimer = null;
  copyUnpaidBtn.addEventListener("click", async () => {
    const msg = buildUnpaidMessage();
    if (!msg) {
      showToast("ไม่มีรายชื่อผู้ค้างชำระในเดือนนี้");
      return;
    }

    await copyTextWithToast(msg, "คัดลอกรายชื่อผู้ค้างชำระแล้ว");

    if (copyUnpaidTimer) clearTimeout(copyUnpaidTimer);
    copyUnpaidBtn.textContent = "✅ คัดลอกแล้ว!";
    copyUnpaidBtn.classList.add("copied");
    copyUnpaidTimer = setTimeout(() => {
      copyUnpaidBtn.classList.remove("copied");
      copyUnpaidBtn.textContent = copyUnpaidBtn.dataset.defaultLabel || "📋 คัดลอกค้างชำระ";
      copyUnpaidTimer = null;
    }, 2500);
  });
}

// Touch swipe gestures for mobile navigation
let frTouchStartX = 0;
let frTouchStartY = 0;
const frCanvas = document.querySelector(".fast-review-canvas");
if (frCanvas) {
  frCanvas.addEventListener("touchstart", (e) => {
    if (!fastReviewIsOpen || fastReviewZoom > 1) return;
    if (e.touches.length === 1) {
      frTouchStartX = e.touches[0].clientX;
      frTouchStartY = e.touches[0].clientY;
    }
  }, { passive: true });

  frCanvas.addEventListener("touchend", (e) => {
    if (!fastReviewIsOpen || actionInFlight || fastReviewZoom > 1) return;
    if (e.changedTouches.length === 1) {
      const diffX = e.changedTouches[0].clientX - frTouchStartX;
      const diffY = e.changedTouches[0].clientY - frTouchStartY;
      // Horizontal swipe detected (threshold 45px, predominantly horizontal)
      if (Math.abs(diffX) > 45 && Math.abs(diffX) > Math.abs(diffY) * 1.4) {
        if (diffX < 0) {
          // Swipe Left -> Next item
          if (fastReviewIndex < fastReviewQueue.length - 1) {
            fastReviewIndex++;
            renderFastReviewItem();
          }
        } else {
          // Swipe Right -> Previous item
          if (fastReviewIndex > 0) {
            fastReviewIndex--;
            renderFastReviewItem();
          }
        }
      }
    }
  }, { passive: true });
}


