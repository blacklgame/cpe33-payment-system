/* ------------------------------------------------------------
   Admin months page: modern KPI strip, 2-column grid, year/search
   filters, and native <dialog> create/edit modal.
   Shares sessionStorage list cache with dashboard.js to save reads.
------------------------------------------------------------ */
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";
import { auth } from "./firebase-admin.js";
import { touchActivity, checkIsInactive, clearActivity } from "../auth-session.js";
import { lastDayOfMonth, computeMonthLedger, formatThaiDate, escapeHtml } from "../dues-ledger.js";

const ADMIN_LIST_CACHE_KEY = "cpe33_admin_list_cache";
const ADMIN_LIST_CACHE_TTL_MS = 60_000;

const welcomeMsg = document.getElementById("welcomeMsg");
const loadingText = document.getElementById("loadingText");
const logoutLink = document.getElementById("logoutLink");
const mainContent = document.getElementById("mainContent");
const monthsSubtitle = document.getElementById("monthsSubtitle");
const monthsHeaderActions = document.getElementById("monthsHeaderActions");
const quickNextMonthBtn = document.getElementById("quickNextMonthBtn");
const openCreateMonthBtn = document.getElementById("openCreateMonthBtn");
const refreshMonthsBtn = document.getElementById("refreshMonthsBtn");

const monthsKpiStrip = document.getElementById("monthsKpiStrip");
const kpiMonthsCollected = document.getElementById("kpiMonthsCollected");
const kpiMonthsCollectedSub = document.getElementById("kpiMonthsCollectedSub");
const kpiMonthsProgressFill = document.getElementById("kpiMonthsProgressFill");
const kpiMonthsPending = document.getElementById("kpiMonthsPending");
const kpiMonthsPendingSub = document.getElementById("kpiMonthsPendingSub");
const kpiMonthsUnpaid = document.getElementById("kpiMonthsUnpaid");
const kpiMonthsUnpaidSub = document.getElementById("kpiMonthsUnpaidSub");
const kpiMonthsCount = document.getElementById("kpiMonthsCount");
const kpiMonthsCountSub = document.getElementById("kpiMonthsCountSub");

const monthsToolbar = document.getElementById("monthsToolbar");
const monthSearchInput = document.getElementById("monthSearchInput");
const monthSearchClear = document.getElementById("monthSearchClear");
const monthsYearTabs = document.getElementById("monthsYearTabs");
const monthsCountInfo = document.getElementById("monthsCountInfo");
const monthsContainer = document.getElementById("monthsContainer");
const monthsEmptyState = document.getElementById("monthsEmptyState");
const monthsEmptyTitle = document.getElementById("monthsEmptyTitle");
const emptyCreateBtn = document.getElementById("emptyCreateBtn");
const adminToast = document.getElementById("adminToast");

// Native <dialog> modal refs
const monthModal = document.getElementById("monthModal");
const monthModalTitle = document.getElementById("monthModalTitle");
const monthModalCloseX = document.getElementById("monthModalCloseX");
const monthCancelBtn = document.getElementById("monthCancelBtn");
const monthForm = document.getElementById("monthForm");
const monthSelect = document.getElementById("monthSelect");
const yearInput = document.getElementById("yearInput");
const amountInput = document.getElementById("amountInput");
const dueDateInput = document.getElementById("dueDateInput");
const lateFeePerDayInput = document.getElementById("lateFeePerDayInput");
const lateFeeMaxInput = document.getElementById("lateFeeMaxInput");
const monthSubmitBtn = document.getElementById("monthSubmitBtn");
const monthFormStatus = document.getElementById("monthFormStatus");

const THAI_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
];

THAI_MONTHS.forEach((name, i) => {
  const opt = document.createElement("option");
  opt.value = String(i + 1);
  opt.textContent = name;
  monthSelect.appendChild(opt);
});

function syncDefaultDueDate() {
  if (!dueDateInput) return;
  const y = Number(yearInput.value);
  const m = Number(monthSelect.value);
  if (Number.isInteger(y) && y >= 2000 && y <= 2100 && Number.isInteger(m) && m >= 1 && m <= 12) {
    dueDateInput.value = lastDayOfMonth(y, m);
  }
}

yearInput.addEventListener("change", syncDefaultDueDate);
monthSelect.addEventListener("change", syncDefaultDueDate);

function setupDialogLightDismissFallback() {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => { pressedOutside = outside(e, dialog); });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close("cancel");
    });
  }
}
setupDialogLightDismissFallback();

let toastTimer = null;
function showToast(msg) {
  if (!adminToast) return;
  adminToast.textContent = msg;
  adminToast.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    adminToast.classList.remove("show");
    toastTimer = null;
  }, 2400);
}

let currentAdminUser = null;
let everConfirmedAdmin = false;
let loadedUsers = [];
let loadedMonths = [];
let loadedMonthlyPayments = {};
let loadedTerminatedNuids = new Set();
let userNameByEmail = new Map();
let selectedAdminYearFilter = null;
let monthSearchQuery = "";

function goToLogin() {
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
    touchActivity();
    welcomeMsg.textContent = `Welcome ${user.email}`;
    mainContent.style.display = "flex";
    if (!everConfirmedAdmin) {
      loadMonths(false);
    }
    return;
  }

  goToLogin();
}

onAuthStateChanged(auth, handleAuthState);

logoutLink.addEventListener("click", async (e) => {
  e.preventDefault();
  invalidateAdminListCache();
  clearActivity();
  await signOut(auth);
  window.location.href = "./login.html";
});

async function authorizedFetch(url, body) {
  if (!currentAdminUser && auth.currentUser) {
    currentAdminUser = auth.currentUser;
  }
  if (!currentAdminUser || !currentAdminUser.email) {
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
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(body)
  });

  if (res.status === 401 || res.status === 403) {
    idToken = await currentAdminUser.getIdToken(true);
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      body: JSON.stringify(body)
    });
  }

  return res;
}

function readAdminListCache(uid) {
  try {
    const raw = sessionStorage.getItem(ADMIN_LIST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.uid !== uid || !parsed.data || Date.now() > parsed.expiresAt) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeAdminListCache(uid, data) {
  try {
    sessionStorage.setItem(
      ADMIN_LIST_CACHE_KEY,
      JSON.stringify({ uid, data, expiresAt: Date.now() + ADMIN_LIST_CACHE_TTL_MS })
    );
  } catch {
    // ignore storage quota errors
  }
}

function invalidateAdminListCache() {
  try { sessionStorage.removeItem(ADMIN_LIST_CACHE_KEY); } catch { /* no-op */ }
}

async function loadMonths(forceFresh = false) {
  loadingText.style.display = "block";
  loadingText.textContent = "กำลังโหลดข้อมูล...";
  monthsContainer.innerHTML = "";

  try {
    let payload = !forceFresh ? readAdminListCache(currentAdminUser?.uid) : null;

    if (!payload) {
      const res = await authorizedFetch("/api/admin/list-data", forceFresh ? { freshUsers: true } : {});

      if (res.status === 401 || res.status === 403) {
        let rejectedEmail = "";
        try {
          const body = await res.json();
          if (body && body.email) rejectedEmail = body.email;
        } catch (_) { /* ignore */ }
        const params = new URLSearchParams({ error: "forbidden" });
        if (rejectedEmail) params.set("email", rejectedEmail);
        window.location.href = "./login.html?" + params.toString();
        return;
      }
      if (!res.ok) throw new Error("Failed to load months data");
      payload = await res.json();
      writeAdminListCache(currentAdminUser?.uid, payload);
    }

    everConfirmedAdmin = true;
    mainContent.style.display = "flex";
    loadingText.style.display = "none";
    if (monthsHeaderActions) monthsHeaderActions.style.display = "flex";

    const { users, payments, months, monthlyPayments } = payload;
    loadedTerminatedNuids = new Set(
      (payments || []).filter((p) => p && p.studentStatus === "termination").map((p) => p.id)
    );
    loadedUsers = (users || []).filter((u) => !loadedTerminatedNuids.has(u.id));
    userNameByEmail = new Map();
    (users || []).forEach((u) => {
      if (u && u.email && u.name) {
        userNameByEmail.set(String(u.email).trim().toLowerCase(), u.name);
      }
    });
    loadedMonths = months || [];
    loadedMonthlyPayments = monthlyPayments || {};

    renderMonthsView();
  } catch (err) {
    console.error("Failed to load months:", err);
    loadingText.textContent = "โหลดข้อมูลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
  }
}

function computeMonthStats(monthDef) {
  const monthId = monthDef.id;
  let paidCount = 0;
  let totalCollected = 0;
  let pendingCount = 0;
  let totalPending = 0;
  let totalUnpaid = 0;
  let totalLateDue = 0;
  let totalExpected = 0;

  loadedUsers.forEach((u) => {
    const record = (loadedMonthlyPayments[u.id] || {})[monthId] || null;
    const ledger = computeMonthLedger(monthDef, record);
    totalCollected += ledger.paidAmount;
    totalExpected += ledger.totalDue;

    if (ledger.paid) {
      paidCount += 1;
    } else if (ledger.reviewStatus === "pending") {
      pendingCount += 1;
      totalPending += (record?.amountPaid || ledger.totalDue);
    } else {
      totalUnpaid += ledger.remainingBalance;
      totalLateDue += ledger.lateFee;
    }
  });

  const activeCount = loadedUsers.length;
  const unpaidPeopleCount = Math.max(0, activeCount - paidCount - pendingCount);
  const pct = activeCount > 0 ? Math.round((paidCount / activeCount) * 100) : 0;

  return {
    paidCount,
    totalCollected,
    pendingCount,
    totalPending,
    unpaidPeopleCount,
    totalUnpaid,
    totalLateDue,
    totalExpected,
    activeCount,
    pct
  };
}

function renderMonthsView() {
  const activeCount = loadedUsers.length;

  if (loadedMonths.length === 0) {
    if (monthsKpiStrip) monthsKpiStrip.style.display = "none";
    if (monthsToolbar) monthsToolbar.style.display = "none";
    monthsContainer.innerHTML = "";
    if (monthsEmptyState) monthsEmptyState.style.display = "flex";
    if (monthsEmptyTitle) monthsEmptyTitle.textContent = "ยังไม่มีรอบเก็บเงินรายเดือน";
    if (monthsSubtitle) monthsSubtitle.textContent = `0 รอบเดือน · ${activeCount} นิสิตที่ยังศึกษา`;
    return;
  }

  let grandCollected = 0;
  let grandExpected = 0;
  let grandPending = 0;
  let grandPendingCount = 0;
  let grandUnpaid = 0;
  let grandLate = 0;

  const statsByMonthId = new Map();
  loadedMonths.forEach((m) => {
    const s = computeMonthStats(m);
    statsByMonthId.set(m.id, s);
    grandCollected += s.totalCollected;
    grandExpected += s.totalExpected;
    grandPending += s.totalPending;
    grandPendingCount += s.pendingCount;
    grandUnpaid += s.totalUnpaid;
    grandLate += s.totalLateDue;
  });

  const overallPct = grandExpected > 0 ? Math.min(100, Math.round((grandCollected / grandExpected) * 100)) : 0;

  if (monthsSubtitle) {
    monthsSubtitle.textContent = `${loadedMonths.length} รอบเดือน · ${activeCount} นิสิตที่ยังศึกษา · เก็บได้ ${overallPct}%`;
  }

  if (monthsKpiStrip) monthsKpiStrip.style.display = "";
  if (kpiMonthsCollected) kpiMonthsCollected.textContent = `฿${grandCollected.toLocaleString("th-TH")}`;
  if (kpiMonthsCollectedSub) kpiMonthsCollectedSub.textContent = `${overallPct}% ของยอดรวม ฿${grandExpected.toLocaleString("th-TH")}`;
  if (kpiMonthsProgressFill) kpiMonthsProgressFill.style.width = `${overallPct}%`;
  if (kpiMonthsPending) kpiMonthsPending.textContent = `฿${grandPending.toLocaleString("th-TH")}`;
  if (kpiMonthsPendingSub) kpiMonthsPendingSub.textContent = `${grandPendingCount} รายการรออนุมัติ`;
  if (kpiMonthsUnpaid) kpiMonthsUnpaid.textContent = `฿${grandUnpaid.toLocaleString("th-TH")}`;
  if (kpiMonthsUnpaidSub) kpiMonthsUnpaidSub.textContent = `รวมค่าปรับล่าช้า ฿${grandLate.toLocaleString("th-TH")}`;
  if (kpiMonthsCount) kpiMonthsCount.textContent = String(loadedMonths.length);
  if (kpiMonthsCountSub) kpiMonthsCountSub.textContent = `${activeCount} นิสิตที่ยังศึกษา`;

  if (monthsToolbar) monthsToolbar.style.display = "";

  // Year filter tabs
  const years = Array.from(new Set(loadedMonths.map((m) => String(m.year || m.id.split("-")[0])))).sort().reverse();
  if (!selectedAdminYearFilter || (!years.includes(selectedAdminYearFilter) && selectedAdminYearFilter !== "all")) {
    selectedAdminYearFilter = years.length > 1 ? "all" : (years[0] || "all");
  }

  if (monthsYearTabs) {
    monthsYearTabs.innerHTML = "";
    if (years.length > 1) {
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = `year-tab-btn ${selectedAdminYearFilter === "all" ? "active" : ""}`;
      allBtn.textContent = "ทั้งหมด";
      allBtn.addEventListener("click", () => {
        selectedAdminYearFilter = "all";
        renderMonthsView();
      });
      monthsYearTabs.appendChild(allBtn);
    }

    years.forEach((yr) => {
      const yrBtn = document.createElement("button");
      yrBtn.type = "button";
      yrBtn.className = `year-tab-btn ${selectedAdminYearFilter === yr ? "active" : ""}`;
      yrBtn.textContent = `ปี ${yr}`;
      yrBtn.addEventListener("click", () => {
        selectedAdminYearFilter = yr;
        renderMonthsView();
      });
      monthsYearTabs.appendChild(yrBtn);
    });
  }

  const tokens = monthSearchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filteredMonths = loadedMonths.filter((m) => {
    const mYr = String(m.year || m.id.split("-")[0]);
    if (selectedAdminYearFilter !== "all" && mYr !== selectedAdminYearFilter) return false;
    if (tokens.length === 0) return true;
    const haystack = `${m.label || ""} ${m.id} ${mYr} ${m.createdBy || ""} ${m.createdByName || ""} ${m.updatedBy || ""} ${m.updatedByName || ""}`.toLowerCase();
    return tokens.every((t) => haystack.includes(t));
  });

  if (monthsCountInfo) {
    monthsCountInfo.textContent = `แสดง ${filteredMonths.length} จาก ${loadedMonths.length} เดือน`;
  }

  monthsContainer.innerHTML = "";
  if (filteredMonths.length === 0) {
    if (monthsEmptyState) monthsEmptyState.style.display = "flex";
    if (monthsEmptyTitle) monthsEmptyTitle.textContent = "ไม่พบเดือนที่ตรงกับคำค้นหา";
    return;
  }

  if (monthsEmptyState) monthsEmptyState.style.display = "none";
  filteredMonths.forEach((m) => {
    monthsContainer.appendChild(buildMonthCard(m, statsByMonthId.get(m.id)));
  });
}

function formatAdminActor(email, storedName) {
  if (!email) return null;
  const cleanEmail = String(email).trim();
  const displayName = (storedName && String(storedName).trim())
    || userNameByEmail.get(cleanEmail.toLowerCase())
    || "";
  if (displayName && displayName.toLowerCase() !== cleanEmail.toLowerCase()) {
    return `${displayName} (${cleanEmail})`;
  }
  return cleanEmail;
}

function buildMonthCard(m, stats) {
  const card = document.createElement("div");
  card.className = `month-card ${stats.pct >= 100 && stats.activeCount > 0 ? "is-complete" : ""}`;

  const rate = Number(m.lateFeePerDay) || 0;
  const maxFee = Number(m.lateFeeMax) || 0;
  let policyHtml;
  if (m.dueDate && rate > 0 && maxFee > 0) {
    policyHtml = `<span class="policy-pill">⏰ ครบกำหนด ${escapeHtml(formatThaiDate(m.dueDate) || m.dueDate)} · ปรับ ${rate}฿/วัน (สูงสุด ${maxFee}฿)</span>`;
  } else if (m.dueDate) {
    policyHtml = `<span class="policy-pill policy-pill-muted">📅 ครบกำหนด ${escapeHtml(formatThaiDate(m.dueDate) || m.dueDate)} · ไม่มีค่าปรับ</span>`;
  } else {
    policyHtml = `<span class="policy-pill policy-pill-muted">ไม่มีค่าปรับล่าช้า</span>`;
  }

  const creatorText = formatAdminActor(m.createdBy, m.createdByName);
  const createdDate = m.createdAt ? formatThaiDate(m.createdAt) : "";
  const updaterText = formatAdminActor(m.updatedBy, m.updatedByName);
  const updatedDate = m.updatedAt ? formatThaiDate(m.updatedAt) : "";

  const creatorLines = [];
  if (creatorText) {
    creatorLines.push(
      `<span class="month-creator-line">👤 สร้างโดย: ${escapeHtml(creatorText)}${createdDate ? ` · ${escapeHtml(createdDate)}` : ""}</span>`
    );
  } else {
    creatorLines.push(`<span class="month-creator-line is-muted">👤 สร้างโดย: ไม่ระบุ</span>`);
  }
  if (updaterText) {
    creatorLines.push(
      `<span class="month-creator-line">✏️ แก้ไขล่าสุด: ${escapeHtml(updaterText)}${updatedDate ? ` · ${escapeHtml(updatedDate)}` : ""}</span>`
    );
  }

  card.innerHTML = `
    <div class="month-card-top">
      <div>
        <div class="month-card-label">${escapeHtml(m.label || m.id)}</div>
        <div class="month-card-id">${escapeHtml(m.id)}</div>
      </div>
      <div class="month-card-amount">฿${Number(m.amount || 0).toLocaleString("th-TH")} / คน</div>
    </div>

    <div class="month-progress-wrap">
      <div class="month-progress-head">
        <span>ชำระครบ ${stats.paidCount} / ${stats.activeCount} คน</span>
        <span class="month-progress-pct">${stats.pct}%</span>
      </div>
      <div class="month-progress-track">
        <div class="month-progress-fill" style="width:${stats.pct}%"></div>
      </div>
    </div>

    <div class="month-metrics-row">
      <div class="month-metric">
        <span class="month-metric-lbl">เก็บได้แล้ว</span>
        <span class="month-metric-val is-ok">฿${stats.totalCollected.toLocaleString("th-TH")}</span>
      </div>
      <div class="month-metric">
        <span class="month-metric-lbl">รอตรวจ</span>
        <span class="month-metric-val is-warn">${stats.pendingCount} คน (฿${stats.totalPending.toLocaleString("th-TH")})</span>
      </div>
      <div class="month-metric">
        <span class="month-metric-lbl">ค้างชำระ</span>
        <span class="month-metric-val is-danger">${stats.unpaidPeopleCount} คน (฿${stats.totalUnpaid.toLocaleString("th-TH")})</span>
      </div>
    </div>

    <div class="month-card-policy">${policyHtml}</div>
    <div class="month-card-creator">${creatorLines.join("")}</div>
  `;

  const actions = document.createElement("div");
  actions.className = "month-card-actions";

  const viewLink = document.createElement("a");
  viewLink.href = `./dashboard.html?month=${encodeURIComponent(m.id)}`;
  viewLink.className = "month-card-link";
  viewLink.textContent = "ดูรายชื่อนิสิต →";
  actions.appendChild(viewLink);

  const btns = document.createElement("div");
  btns.className = "month-card-btns";

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "month-edit-btn";
  editBtn.textContent = "✏️ แก้ไข";
  editBtn.addEventListener("click", () => openEditMonthModal(m));
  btns.appendChild(editBtn);

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "month-delete-btn";
  deleteBtn.textContent = "🗑️ ลบ";
  deleteBtn.addEventListener("click", () => handleDeleteMonth(m, deleteBtn));
  btns.appendChild(deleteBtn);

  actions.appendChild(btns);
  card.appendChild(actions);

  return card;
}

function openMonthModal({ title, year, month, amount, dueDate, rate, maxFee }) {
  if (!monthModal || typeof monthModal.showModal !== "function") return;
  if (monthModalTitle) monthModalTitle.textContent = title;
  yearInput.value = String(year);
  monthSelect.value = String(month);
  amountInput.value = amount ? String(amount) : "";
  if (dueDateInput) dueDateInput.value = dueDate !== undefined ? dueDate : lastDayOfMonth(year, month);
  if (lateFeePerDayInput) lateFeePerDayInput.value = String(rate);
  if (lateFeeMaxInput) lateFeeMaxInput.value = String(maxFee);

  monthFormStatus.textContent = "";
  monthFormStatus.className = "status-text";

  monthModal.returnValue = "";
  monthModal.addEventListener("close", () => {
    monthModal.returnValue = "";
  }, { once: true });
  monthModal.showModal();
  amountInput.focus();
  amountInput.select();
}

function openCreateMonthModal() {
  const now = new Date();
  const latest = loadedMonths[0];
  openMonthModal({
    title: "สร้างรอบเก็บเงินใหม่",
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    amount: latest ? Number(latest.amount || 0) : "",
    dueDate: lastDayOfMonth(now.getFullYear(), now.getMonth() + 1),
    rate: 1,
    maxFee: 5
  });
}

function openQuickNextMonthModal() {
  const now = new Date();
  let nextYear = now.getFullYear();
  let nextMonth = now.getMonth() + 1;

  if (loadedMonths.length > 0) {
    const sortedAsc = loadedMonths.slice().sort((a, b) => a.id.localeCompare(b.id));
    const last = sortedAsc[sortedAsc.length - 1];
    const [ly, lm] = last.id.split("-").map(Number);
    if (lm === 12) {
      nextYear = ly + 1;
      nextMonth = 1;
    } else {
      nextYear = ly;
      nextMonth = lm + 1;
    }
    const existingSet = new Set(loadedMonths.map((m) => m.id));
    while (existingSet.has(`${nextYear}-${String(nextMonth).padStart(2, "0")}`)) {
      if (nextMonth === 12) { nextYear += 1; nextMonth = 1; }
      else { nextMonth += 1; }
    }
  }

  const latest = loadedMonths[0];
  openMonthModal({
    title: "⚡ สร้างเดือนถัดไป",
    year: nextYear,
    month: nextMonth,
    amount: latest ? Number(latest.amount || 0) : "",
    dueDate: lastDayOfMonth(nextYear, nextMonth),
    rate: 1,
    maxFee: 5
  });
}

function openEditMonthModal(m) {
  const yr = Number(m.year || m.id.split("-")[0]);
  const mo = Number(m.month || m.id.split("-")[1]);
  openMonthModal({
    title: `แก้ไขรอบ: ${m.label || m.id}`,
    year: yr,
    month: mo,
    amount: Number(m.amount || 0),
    dueDate: m.dueDate || lastDayOfMonth(yr, mo),
    rate: m.lateFeePerDay != null ? Number(m.lateFeePerDay) : 0,
    maxFee: m.lateFeeMax != null ? Number(m.lateFeeMax) : 0
  });
}

if (openCreateMonthBtn) openCreateMonthBtn.addEventListener("click", openCreateMonthModal);
if (emptyCreateBtn) emptyCreateBtn.addEventListener("click", openCreateMonthModal);
if (quickNextMonthBtn) quickNextMonthBtn.addEventListener("click", openQuickNextMonthModal);
if (monthModalCloseX) monthModalCloseX.addEventListener("click", () => monthModal.close("cancel"));
if (monthCancelBtn) monthCancelBtn.addEventListener("click", () => monthModal.close("cancel"));

if (refreshMonthsBtn) {
  const origText = refreshMonthsBtn.textContent.trim();
  refreshMonthsBtn.addEventListener("click", async () => {
    refreshMonthsBtn.disabled = true;
    refreshMonthsBtn.textContent = "⏳ กำลังโหลด...";
    try {
      await loadMonths(true);
      showToast("อัปเดตข้อมูลล่าสุดแล้ว");
    } finally {
      refreshMonthsBtn.disabled = false;
      refreshMonthsBtn.textContent = origText;
    }
  });
}

if (monthSearchInput) {
  monthSearchInput.addEventListener("input", () => {
    monthSearchQuery = monthSearchInput.value;
    if (monthSearchClear) monthSearchClear.classList.toggle("show", monthSearchQuery.length > 0);
    renderMonthsView();
  });
}

if (monthSearchClear) {
  monthSearchClear.addEventListener("click", () => {
    monthSearchInput.value = "";
    monthSearchQuery = "";
    monthSearchClear.classList.remove("show");
    renderMonthsView();
    monthSearchInput.focus();
  });
}

async function handleDeleteMonth(m, triggerEl) {
  const confirmed = window.confirm(
    `ยืนยันลบเดือน "${m.label || m.id}"?\nสลิปที่นิสิตส่งไว้แล้วจะยังอยู่ในระบบ แต่เดือนนี้จะหายไปจากตัวเลือก`
  );
  if (!confirmed) return;

  triggerEl.disabled = true;
  triggerEl.textContent = "กำลังลบ...";
  try {
    const res = await authorizedFetch("/api/admin/create-month", { action: "delete", monthId: m.id });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Delete failed");
    }
    invalidateAdminListCache();
    showToast(`ลบเดือน ${m.label || m.id} แล้ว`);
    await loadMonths(true);
  } catch (err) {
    console.error("Delete month failed:", err);
    alert("ลบเดือนไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
    triggerEl.disabled = false;
    triggerEl.textContent = "🗑️ ลบ";
  }
}

monthForm.addEventListener("submit", async (e) => {
  e.preventDefault();

  const year = Number(yearInput.value);
  const month = Number(monthSelect.value);
  const amount = Number(amountInput.value);
  const dueDate = dueDateInput ? dueDateInput.value.trim() : "";
  const lateFeePerDay = lateFeePerDayInput ? Number(lateFeePerDayInput.value) : 1;
  const lateFeeMax = lateFeeMaxInput ? Number(lateFeeMaxInput.value) : 5;

  monthFormStatus.textContent = "";
  monthFormStatus.className = "status-text";

  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    monthFormStatus.textContent = "กรุณากรอกปี ค.ศ. ให้ถูกต้อง";
    monthFormStatus.className = "status-text error";
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    monthFormStatus.textContent = "กรุณากรอกจำนวนเงินให้ถูกต้อง";
    monthFormStatus.className = "status-text error";
    return;
  }
  if (!Number.isFinite(lateFeePerDay) || lateFeePerDay < 0 || !Number.isFinite(lateFeeMax) || lateFeeMax < 0) {
    monthFormStatus.textContent = "กรุณากรอกค่าปรับล่าช้าให้ถูกต้อง (0 ขึ้นไป)";
    monthFormStatus.className = "status-text error";
    return;
  }

  monthSubmitBtn.disabled = true;
  monthSubmitBtn.textContent = "กำลังบันทึก...";

  try {
    const res = await authorizedFetch("/api/admin/create-month", {
      year,
      month,
      amount,
      dueDate: dueDate || null,
      lateFeePerDay,
      lateFeeMax
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || "Save failed");
    }

    invalidateAdminListCache();
    monthModal.close("saved");
    showToast("บันทึกเดือนสำเร็จ");
    await loadMonths(true);
  } catch (err) {
    console.error("Save month failed:", err);
    monthFormStatus.textContent = "บันทึกไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
    monthFormStatus.className = "status-text error";
  } finally {
    monthSubmitBtn.disabled = false;
    monthSubmitBtn.textContent = "บันทึกเดือนนี้";
  }
});
