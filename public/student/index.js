import { collection, getDocs, doc, getDoc } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-firestore.js";
import { signOut } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";
import { db, auth } from "../firebase.js";
import { ensureSignedInAsNuid, clearActivity } from "../auth-session.js";
import { computeMonthLedger, formatThaiDate, escapeHtml } from "../dues-ledger.js";

const raw = sessionStorage.getItem("cpe33_user");
let user = null;

function renderUserProfileCard(u) {
  if (!u) return;
  const userNameEl = document.getElementById("userName");
  const userEmailEl = document.getElementById("userEmail");
  const nuidBadgeEl = document.getElementById("nuidBadge");
  const avatarEl = document.getElementById("userAvatar") || document.querySelector(".avatar-placeholder");

  if (userNameEl) userNameEl.textContent = u.name || "-";
  if (userEmailEl) userEmailEl.textContent = u.email || "-";
  if (nuidBadgeEl) nuidBadgeEl.textContent = `รหัสนิสิต: ${u.id || "-"}`;

  if (avatarEl) {
    const initial = u.name ? u.name.trim()[0].toUpperCase() : "?";
    if (u.photoURL) {
      avatarEl.innerHTML = "";
      const img = document.createElement("img");
      img.className = "avatar-img";
      img.src = u.photoURL;
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => {
        avatarEl.innerHTML = "";
        avatarEl.textContent = initial;
      };
      avatarEl.appendChild(img);
    } else {
      avatarEl.innerHTML = "";
      avatarEl.textContent = initial;
    }
  }
}

if (!raw) {
  window.location.href = "../index.html";
} else {
  user = JSON.parse(raw);
  renderUserProfileCard(user);
}

document.getElementById("logoutLink").addEventListener("click", async (e) => {
  e.preventDefault();
  sessionStorage.removeItem("cpe33_user");
  clearActivity();
  try {
    await signOut(auth);
  } catch (err) {
    console.error("Sign-out error:", err);
  }
  window.location.href = "../index.html";
});

/* ------------------------------------------------------------
   2) Monthly dues list + 3 Payment Options Engine
------------------------------------------------------------ */
const CLOUDINARY_CLOUD_NAME = "egcc6hml";
const ANNOUNCEMENT_CACHE_KEY = "cpe33_announcement_cache";
const ANNOUNCEMENT_CACHE_TTL_MS = 5 * 60_000;
const MONTHS_CACHE_KEY = "cpe33_months_cache";
const MONTHS_CACHE_TTL_MS = 5 * 60_000;

const cohortAnnouncementBanner = document.getElementById("cohortAnnouncementBanner");
const monthsHint = document.getElementById("monthsHint");
const monthsList = document.getElementById("monthsList");
const monthSelect = document.getElementById("monthSelect");
const monthSelectGroup = document.getElementById("monthSelectGroup");
const installmentGroup = document.getElementById("installmentGroup");
const installmentAmountInput = document.getElementById("installmentAmount");
const installmentHint = document.getElementById("installmentHint");
const installmentErrorText = document.getElementById("installmentErrorText");
const installmentPresets = document.getElementById("installmentPresets");

const optFull = document.getElementById("optFull");
const optInstallment = document.getElementById("optInstallment");
const optAll = document.getElementById("optAll");
const optFullLabel = document.getElementById("optFullLabel");
const optInstallmentLabel = document.getElementById("optInstallmentLabel");
const optAllLabel = document.getElementById("optAllLabel");
const optFullPrice = document.getElementById("optFullPrice");
const optAllPrice = document.getElementById("optAllPrice");

const summaryPayAmount = document.getElementById("summaryPayAmount");
const summaryLateFeeRow = document.getElementById("summaryLateFeeRow");
const summaryLateFeeAmount = document.getElementById("summaryLateFeeAmount");
const summaryRemainingAmount = document.getElementById("summaryRemainingAmount");
const summaryRemainingRow = document.getElementById("summaryRemainingRow");

const debtSummaryCard = document.getElementById("debtSummaryCard");
const debtSummaryTitle = document.getElementById("debtSummaryTitle");
const debtSummarySub = document.getElementById("debtSummarySub");
const debtSummaryAmount = document.getElementById("debtSummaryAmount");
const payAllQuickBtn = document.getElementById("payAllQuickBtn");
const kpiPaidRatio = document.getElementById("kpiPaidRatio");
const kpiPaidBarFill = document.getElementById("kpiPaidBarFill");
const kpiPaidSub = document.getElementById("kpiPaidSub");
const kpiNextMonthCard = document.querySelector(".s-kpi.kpi-next");
const kpiNextMonthTitle = document.getElementById("kpiNextMonthTitle");
const kpiNextMonthSub = document.getElementById("kpiNextMonthSub");
const rejectedAlertBanner = document.getElementById("rejectedAlertBanner");

const slipDropZone = document.getElementById("slipDropZone");
const fileInput = document.getElementById("fileInput");
const fileNameLabel = document.getElementById("fileName");
const previewWrap = document.getElementById("previewWrap");
const previewImg = document.getElementById("previewImg");
const clearFileBtn = document.getElementById("clearFileBtn");
const sendBtn = document.getElementById("sendBtn");
const statusText = document.getElementById("statusText");
const chooseBtn = document.getElementById("chooseBtn") || document.querySelector(".btn-choose");

const mediaLightbox = document.getElementById("mediaLightbox");
const mediaLightboxTitle = document.getElementById("mediaLightboxTitle");
const mediaLightboxSub = document.getElementById("mediaLightboxSub");
const mediaLightboxImg = document.getElementById("mediaLightboxImg");
const mediaLightboxOpenTab = document.getElementById("mediaLightboxOpenTab");
const mediaLightboxClose = document.getElementById("mediaLightboxClose");
const mediaLightboxCloseBtn = document.getElementById("mediaLightboxCloseBtn");
const btnZoomQr = document.getElementById("btnZoomQr");

let selectedFile = null;
let terminated = false;
let loadedMonths = [];
let loadedStatusByMonth = {};
let payableMonthsList = [];
let initialMonthQueryHandled = false;

const MONTH_PILL_META = {
  paid: { label: "จ่ายแล้ว", cls: "pill-paid", tone: "tone-paid" },
  pending: { label: "รอตรวจสอบ", cls: "pill-pending", tone: "tone-pending" },
  unpaid: { label: "ยังไม่จ่าย", cls: "pill-unpaid", tone: "tone-unpaid" },
  partial: { label: "ผ่อนจ่าย", cls: "pill-partial", tone: "tone-partial" },
  rejected: { label: "ถูกปฏิเสธ", cls: "pill-rejected", tone: "tone-rejected" }
};

/* ── Native <dialog> Lightbox (with Safari closedBy fallback) ── */
function openMediaLightbox({ title, subtitle, imgSrc, externalUrl }) {
  if (!mediaLightbox || !mediaLightboxImg) return;
  if (mediaLightboxTitle) mediaLightboxTitle.textContent = title || "รูปภาพ";
  if (mediaLightboxSub) mediaLightboxSub.textContent = subtitle || "";
  mediaLightboxImg.src = imgSrc || "";
  if (mediaLightboxOpenTab) {
    if (externalUrl && externalUrl.startsWith("https://")) {
      mediaLightboxOpenTab.href = externalUrl;
      mediaLightboxOpenTab.style.display = "inline-flex";
    } else {
      mediaLightboxOpenTab.style.display = "none";
      mediaLightboxOpenTab.href = "#";
    }
  }
  if (typeof mediaLightbox.showModal === "function") {
    if (!mediaLightbox.open) mediaLightbox.showModal();
  }
}

if (mediaLightbox) {
  if (mediaLightboxClose) mediaLightboxClose.addEventListener("click", () => mediaLightbox.close());
  if (mediaLightboxCloseBtn) mediaLightboxCloseBtn.addEventListener("click", () => mediaLightbox.close());
  mediaLightbox.addEventListener("close", () => {
    if (mediaLightboxImg) mediaLightboxImg.src = "";
  });

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    mediaLightbox.addEventListener("click", (event) => {
      if (event.target !== mediaLightbox) return;
      const rect = mediaLightbox.getBoundingClientRect();
      const inside = (
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width
      );
      if (!inside) mediaLightbox.close();
    });
  }
}

if (btnZoomQr) {
  btnZoomQr.addEventListener("click", () => {
    openMediaLightbox({
      title: "Thai QR Payment — CPE33",
      subtitle: "บัญชีธนาคารกสิกรไทย · เลขที่ 236-8-55805-5",
      imgSrc: "../assets/qr-promptpay.jpg",
      externalUrl: null
    });
  });
}

/* ── Installment Validation & ARIA Sync ──────────────────────── */
const supportsUserInvalid = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("selector(:user-invalid)");
let installmentTouched = false;

function linkFieldError(el, shown) {
  const errorId = el?.dataset?.error;
  if (!errorId) return;
  const ids = (el.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
  else el.removeAttribute("aria-describedby");
}

function syncInstallmentValidation(forceShow = false) {
  if (!installmentAmountInput) return;
  const active = getSelectedPaymentMode() === "installment" && !installmentAmountInput.disabled;
  installmentAmountInput.required = active;

  if (!active) {
    installmentAmountInput.classList.remove("user-invalid-fallback");
    installmentAmountInput.setAttribute("aria-invalid", "false");
    linkFieldError(installmentAmountInput, false);
    return;
  }

  const maxVal = parseFloat(installmentAmountInput.max) || 0;
  const val = parseFloat(installmentAmountInput.value);
  const isValid = Number.isFinite(val) && val >= 1 && (maxVal <= 0 || val <= maxVal);

  if (!isValid && installmentErrorText) {
    if (maxVal > 0 && Number.isFinite(val) && val > maxVal) {
      installmentErrorText.textContent = `จำนวนเงินต้องไม่เกินยอดค้างชำระ (${maxVal.toLocaleString("th-TH")} บาท)`;
    } else {
      installmentErrorText.textContent = "กรุณาระบุจำนวนเงินตั้งแต่ 1 บาทขึ้นไป";
    }
  }

  const showInvalid = supportsUserInvalid
    ? (installmentAmountInput.matches(":user-invalid") || (forceShow && !isValid))
    : ((installmentTouched || forceShow) && !isValid);

  installmentAmountInput.classList.toggle("user-invalid-fallback", showInvalid && !isValid);
  installmentAmountInput.setAttribute("aria-invalid", showInvalid && !isValid ? "true" : "false");
  linkFieldError(installmentAmountInput, showInvalid && !isValid);
}

if (installmentAmountInput) {
  installmentAmountInput.addEventListener("blur", () => {
    installmentTouched = true;
    syncInstallmentValidation(false);
  });
  installmentAmountInput.addEventListener("input", () => {
    updatePaymentSummary();
    syncInstallmentValidation(false);
  });
}

if (installmentPresets) {
  installmentPresets.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ratio]");
    if (!btn || installmentAmountInput.disabled) return;
    const ratio = parseFloat(btn.dataset.ratio) || 1;
    const selectedMonthId = monthSelect.value;
    const currentMonth = payableMonthsList.find((m) => m.id === selectedMonthId) || payableMonthsList[0];
    if (!currentMonth) return;
    const targetAmt = Math.max(1, Math.round(currentMonth.remainingBalance * ratio * 100) / 100);
    installmentAmountInput.value = String(targetAmt);
    installmentTouched = true;
    updatePaymentSummary();
    syncInstallmentValidation(false);
  });
}

function selectMonthForPayment(monthId) {
  if (!monthId || terminated) return;
  const found = payableMonthsList.find((m) => m.id === monthId);
  if (!found) return;
  if (optFull) optFull.checked = true;
  monthSelect.value = monthId;
  updatePaymentOptionUi();
  const uploadCard = document.getElementById("uploadCard");
  if (uploadCard) uploadCard.scrollIntoView({ behavior: "smooth", block: "start" });
}

function disableUploadUi(message) {
  monthSelect.disabled = true;
  installmentAmountInput.disabled = true;
  fileInput.disabled = true;
  sendBtn.disabled = true;
  if (chooseBtn) {
    chooseBtn.style.pointerEvents = "none";
    chooseBtn.style.opacity = "0.5";
  }
  if (message) {
    statusText.textContent = message;
    statusText.className = "status-text error";
  }
  syncInstallmentValidation(false);
}

function getLedgerInfo(m, statusRecord) {
  return computeMonthLedger(m, statusRecord);
}

function renderDebtAndAlerts(months, statusByMonth) {
  let totalRemaining = 0;
  let totalLateFee = 0;
  let totalPaidAmt = 0;
  let totalDueAll = 0;
  let paidMonthsCount = 0;
  let unpaidMonthsCount = 0;
  let pendingMonthsCount = 0;
  let nextUnpaidMonth = null;

  const chronological = months.slice().sort((a, b) => a.id.localeCompare(b.id));
  chronological.forEach((m) => {
    const ledger = getLedgerInfo(m, statusByMonth[m.id]);
    totalDueAll += ledger.totalDue;
    totalPaidAmt += ledger.paidAmount;

    if (ledger.paid) {
      paidMonthsCount += 1;
    } else if (ledger.reviewStatus === "pending") {
      pendingMonthsCount += 1;
    } else if (ledger.remainingBalance > 0) {
      unpaidMonthsCount += 1;
      totalRemaining += ledger.remainingBalance;
      totalLateFee += ledger.lateFee;
      if (!nextUnpaidMonth) nextUnpaidMonth = { m, ledger };
    }
  });

  if (debtSummaryCard) {
    if (terminated) {
      debtSummaryCard.classList.remove("debt-clear", "debt-due", "debt-pending");
      debtSummaryCard.classList.add("debt-due");
      debtSummaryTitle.textContent = "สถานะนิสิต: พ้นสภาพ";
      debtSummaryAmount.textContent = "ระงับการชำระ";
      debtSummarySub.textContent = "กรุณาติดต่อผู้ดูแลระบบ";
      if (payAllQuickBtn) payAllQuickBtn.style.display = "none";
    } else if (months.length === 0) {
      debtSummaryCard.classList.remove("debt-clear", "debt-due", "debt-pending");
      debtSummaryTitle.textContent = "ยอดค้างชำระรวม";
      debtSummaryAmount.textContent = "฿0";
      debtSummarySub.textContent = "ยังไม่มีรอบเก็บเงินที่เปิดไว้";
      if (payAllQuickBtn) payAllQuickBtn.style.display = "none";
    } else {
      debtSummaryCard.classList.remove("debt-clear", "debt-due", "debt-pending");

      if (totalRemaining === 0 && pendingMonthsCount === 0) {
        debtSummaryCard.classList.add("debt-clear");
        debtSummaryTitle.textContent = "ชำระครบทุกเดือนแล้ว ✓";
        debtSummarySub.textContent = `ครบทั้ง ${months.length} เดือน ไม่มียอดค้างชำระ`;
        debtSummaryAmount.textContent = "฿0.00";
        if (payAllQuickBtn) payAllQuickBtn.style.display = "none";
      } else if (totalRemaining === 0 && pendingMonthsCount > 0) {
        debtSummaryCard.classList.add("debt-pending");
        debtSummaryTitle.textContent = "รอตรวจสอบสลิป";
        debtSummarySub.textContent = `มีสลิปรอผู้ดูแลระบบตรวจสอบ ${pendingMonthsCount} เดือน`;
        debtSummaryAmount.textContent = "รออนุมัติ";
        if (payAllQuickBtn) payAllQuickBtn.style.display = "none";
      } else {
        debtSummaryCard.classList.add("debt-due");
        debtSummaryTitle.textContent = `ค้างชำระ ${unpaidMonthsCount} เดือน`;
        debtSummarySub.textContent = totalLateFee > 0
          ? `รวมค่าปรับล่าช้า +฿${totalLateFee.toLocaleString("th-TH")}`
          : "โอนแล้วแนบสลิปด้านล่างได้เลย";
        debtSummaryAmount.textContent = `฿${totalRemaining.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        if (payAllQuickBtn) payAllQuickBtn.style.display = unpaidMonthsCount > 1 ? "inline-flex" : "none";
      }
    }
  }

  if (kpiPaidRatio && kpiPaidBarFill && kpiPaidSub) {
    if (months.length === 0) {
      kpiPaidRatio.textContent = "0 / 0 เดือน";
      kpiPaidBarFill.style.width = "0%";
      kpiPaidSub.textContent = "ยังไม่มีรอบเก็บเงิน";
    } else {
      const pct = Math.round((paidMonthsCount / months.length) * 100);
      kpiPaidRatio.textContent = `${paidMonthsCount} / ${months.length} เดือน`;
      kpiPaidBarFill.style.width = `${pct}%`;
      const parts = [`ชำระแล้ว ฿${totalPaidAmt.toLocaleString("th-TH")}`];
      if (pendingMonthsCount > 0) parts.push(`รอตรวจ ${pendingMonthsCount} เดือน`);
      else if (totalDueAll > 0) parts.push(`${pct}% ของทั้งหมด`);
      kpiPaidSub.textContent = parts.join(" · ");
    }
  }

  if (kpiNextMonthTitle && kpiNextMonthSub && kpiNextMonthCard) {
    kpiNextMonthCard.classList.remove("is-clear", "is-overdue");
    if (terminated) {
      kpiNextMonthTitle.textContent = "-";
      kpiNextMonthSub.textContent = "บัญชีถูกระงับการใช้งาน";
    } else if (months.length === 0) {
      kpiNextMonthTitle.textContent = "-";
      kpiNextMonthSub.textContent = "ยังไม่มีรอบเดือน";
    } else if (nextUnpaidMonth) {
      const { m, ledger } = nextUnpaidMonth;
      kpiNextMonthTitle.textContent = m.label || m.id;
      const dueStr = ledger.dueDate ? `ครบกำหนด ${formatThaiDate(ledger.dueDate)}` : "ยังไม่ระบุวันครบกำหนด";
      if (ledger.isOverdue) {
        kpiNextMonthCard.classList.add("is-overdue");
        kpiNextMonthSub.textContent = `เลยกำหนด ${ledger.daysLate} วัน (+ค่าปรับ ฿${ledger.lateFee}) · ฿${ledger.remainingBalance.toLocaleString("th-TH")}`;
      } else {
        kpiNextMonthSub.textContent = `${dueStr} · ค้าง ฿${ledger.remainingBalance.toLocaleString("th-TH")}`;
      }
    } else if (pendingMonthsCount > 0) {
      kpiNextMonthTitle.textContent = "รอตรวจสอบ";
      kpiNextMonthSub.textContent = `กำลังรอตรวจสอบสลิป ${pendingMonthsCount} เดือน`;
    } else {
      kpiNextMonthCard.classList.add("is-clear");
      kpiNextMonthTitle.textContent = "ครบทุกเดือนแล้ว ✓";
      kpiNextMonthSub.textContent = "ไม่มีรายการค้างชำระ";
    }
  }

  if (rejectedAlertBanner) {
    const rejectedList = months
      .map((m) => ({ m, rec: statusByMonth[m.id], ledger: getLedgerInfo(m, statusByMonth[m.id]) }))
      .filter(({ rec, ledger }) => !ledger.paid && rec && rec.reviewStatus === "rejected");

    if (rejectedList.length === 0) {
      rejectedAlertBanner.style.display = "none";
      rejectedAlertBanner.innerHTML = "";
    } else {
      rejectedAlertBanner.style.display = "flex";
      rejectedAlertBanner.innerHTML = "";

      const title = document.createElement("div");
      title.className = "rejected-alert-title";
      title.textContent = `⚠️ สลิปถูกปฏิเสธ (${rejectedList.length} เดือน) — กรุณาตรวจสอบและอัปโหลดใหม่`;
      rejectedAlertBanner.appendChild(title);

      rejectedList.forEach(({ m, rec }) => {
        const item = document.createElement("div");
        item.className = "rejected-alert-item";

        const textSpan = document.createElement("span");
        textSpan.innerHTML = `• <strong>${escapeHtml(m.label || m.id)}</strong>${rec.rejectReason ? `: ${escapeHtml(rec.rejectReason)}` : " (ถูกปฏิเสธโดยผู้ดูแลระบบ)"}`;
        item.appendChild(textSpan);

        if (!terminated) {
          const fixBtn = document.createElement("button");
          fixBtn.type = "button";
          fixBtn.className = "btn-row-action is-pay";
          fixBtn.textContent = "อัปโหลดสลิปใหม่ →";
          fixBtn.addEventListener("click", () => selectMonthForPayment(m.id));
          item.appendChild(fixBtn);
        }

        rejectedAlertBanner.appendChild(item);
      });
    }
  }
}

if (payAllQuickBtn) {
  payAllQuickBtn.addEventListener("click", () => {
    if (optAll && !terminated) {
      optAll.checked = true;
      updatePaymentOptionUi();
      const uploadCard = document.getElementById("uploadCard");
      if (uploadCard) uploadCard.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
}

function readSessionCache(key) {
  try {
    const rawCached = sessionStorage.getItem(key);
    if (!rawCached) return null;
    const parsed = JSON.parse(rawCached);
    if (!parsed || parsed.expiresAt <= Date.now()) return null;
    return parsed.data;
  } catch (_) {
    return null;
  }
}

function writeSessionCache(key, data, ttlMs) {
  try {
    sessionStorage.setItem(key, JSON.stringify({
      expiresAt: Date.now() + ttlMs,
      data
    }));
  } catch (_) {}
}

function renderCohortAnnouncement(ann) {
  if (!cohortAnnouncementBanner) return;
  if (!ann || !ann.enabled || !ann.message) {
    cohortAnnouncementBanner.style.display = "none";
    cohortAnnouncementBanner.textContent = "";
    return;
  }
  const tone = ["info", "warn", "ok"].includes(ann.tone) ? ann.tone : "info";
  cohortAnnouncementBanner.className = `cohort-announcement tone-${tone}`;
  cohortAnnouncementBanner.textContent = ann.message;
  cohortAnnouncementBanner.style.display = "block";
}

async function loadCohortAnnouncement() {
  if (!cohortAnnouncementBanner) return;
  const cached = readSessionCache(ANNOUNCEMENT_CACHE_KEY);
  if (cached !== null) {
    renderCohortAnnouncement(cached);
  }
  try {
    const fbUser = auth.currentUser;
    if (!fbUser) return;
    const token = await fbUser.getIdToken();
    const res = await fetch("/api/events/list?action=announcement", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store"
    });
    if (!res.ok) return;
    const data = await res.json();
    const ann = data?.announcement || null;
    writeSessionCache(ANNOUNCEMENT_CACHE_KEY, ann || {}, ANNOUNCEMENT_CACHE_TTL_MS);
    renderCohortAnnouncement(ann);
  } catch (_) {}
}

async function computeFileSha256Hex(file) {
  if (!file || !window.crypto?.subtle) return null;
  try {
    const buf = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch (_) {
    return null;
  }
}

async function loadMonthsAndStatus() {
  if (!user) return;

  try {
    await ensureSignedInAsNuid(user.id);
    loadCohortAnnouncement();

    const cachedMonths = readSessionCache(MONTHS_CACHE_KEY);
    const [paymentSnap, monthsSnap, monthlySnap] = await Promise.all([
      getDoc(doc(db, "payments", user.id)),
      Array.isArray(cachedMonths) ? Promise.resolve(null) : getDocs(collection(db, "months")),
      getDocs(collection(db, "payments", user.id, "months"))
    ]);

    if (paymentSnap.exists() && paymentSnap.data().studentStatus === "termination") {
      terminated = true;
    }

    if (Array.isArray(cachedMonths)) {
      loadedMonths = cachedMonths.slice().sort((a, b) => b.id.localeCompare(a.id));
    } else {
      loadedMonths = monthsSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => b.id.localeCompare(a.id));
      writeSessionCache(MONTHS_CACHE_KEY, loadedMonths, MONTHS_CACHE_TTL_MS);
    }

    loadedStatusByMonth = {};
    monthlySnap.docs.forEach((d) => {
      loadedStatusByMonth[d.id] = d.data();
    });

    renderDebtAndAlerts(loadedMonths, loadedStatusByMonth);
    renderMonthsList(loadedMonths, loadedStatusByMonth);
    populateMonthPicker(loadedMonths, loadedStatusByMonth);

    if (terminated) {
      disableUploadUi("บัญชีของคุณพ้นสภาพนิสิตแล้ว ไม่สามารถอัปโหลดสลิปได้ กรุณาติดต่อผู้ดูแลระบบ");
    }
  } catch (err) {
    console.error("Failed to load months:", err);
    if (err.message === "Session expired due to inactivity" || err.message === "User not signed in") {
      sessionStorage.removeItem("cpe33_user");
      window.location.href = "../index.html";
      return;
    }
    monthsHint.textContent = "โหลดข้อมูลไม่สำเร็จ กรุณาลองรีเฟรชหน้านี้อีกครั้ง";
  }
}

let selectedYearFilter = null;

function renderMonthsList(months, statusByMonth) {
  monthsList.innerHTML = "";

  if (months.length === 0) {
    monthsHint.textContent = "ยังไม่มีเดือนที่เปิดให้ชำระเงิน กรุณารอผู้ดูแลระบบเปิดเดือนใหม่";
    const oldTabs = document.getElementById("loginedYearTabs");
    if (oldTabs) oldTabs.remove();
    return;
  }

  monthsHint.textContent = "รายการเดือนและสถานะการชำระเงินของคุณ";

  const years = Array.from(new Set(months.map((m) => String(m.year || m.id.split("-")[0])))).sort().reverse();

  if (!selectedYearFilter || (!years.includes(selectedYearFilter) && selectedYearFilter !== "all")) {
    selectedYearFilter = years[0] || "all";
  }

  let tabsBar = document.getElementById("loginedYearTabs");
  if (!tabsBar) {
    tabsBar = document.createElement("div");
    tabsBar.id = "loginedYearTabs";
    tabsBar.className = "year-tabs-container";
    monthsList.parentNode.insertBefore(tabsBar, monthsList);
  }
  tabsBar.innerHTML = "";

  if (years.length > 1) {
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `year-tab-btn ${selectedYearFilter === "all" ? "active" : ""}`;
    allBtn.textContent = "ทั้งหมด";
    allBtn.addEventListener("click", () => {
      selectedYearFilter = "all";
      renderMonthsList(months, statusByMonth);
    });
    tabsBar.appendChild(allBtn);
  }

  years.forEach((yr) => {
    const yrBtn = document.createElement("button");
    yrBtn.type = "button";
    yrBtn.className = `year-tab-btn ${selectedYearFilter === yr ? "active" : ""}`;
    yrBtn.textContent = `ปี ${yr}`;
    yrBtn.addEventListener("click", () => {
      selectedYearFilter = yr;
      renderMonthsList(months, statusByMonth);
    });
    tabsBar.appendChild(yrBtn);
  });

  const filteredMonths = months.filter((m) => {
    if (selectedYearFilter === "all") return true;
    const mYr = String(m.year || m.id.split("-")[0]);
    return mYr === selectedYearFilter;
  });

  filteredMonths.forEach((m) => {
    const rec = statusByMonth[m.id];
    const ledger = getLedgerInfo(m, rec);

    let stateKey = "unpaid";
    let labelText = MONTH_PILL_META.unpaid.label;

    if (ledger.paid) {
      stateKey = "paid";
      labelText = MONTH_PILL_META.paid.label;
    } else if (ledger.reviewStatus === "pending") {
      stateKey = "pending";
      labelText = MONTH_PILL_META.pending.label;
    } else if (ledger.paidAmount > 0) {
      stateKey = "partial";
      labelText = `ผ่อนชำระแล้ว ${ledger.paidAmount.toLocaleString("th-TH")}/${ledger.totalDue.toLocaleString("th-TH")} บาท`;
    } else if (ledger.reviewStatus === "rejected") {
      stateKey = "rejected";
      labelText = MONTH_PILL_META.rejected.label;
    }

    const pillMeta = MONTH_PILL_META[stateKey] || MONTH_PILL_META.unpaid;

    const row = document.createElement("div");
    row.className = `month-row ${pillMeta.tone}`;

    const dueLabel = ledger.dueDate && !ledger.paid ? ` · ครบกำหนด ${escapeHtml(formatThaiDate(ledger.dueDate))}` : "";
    const lateBadge = ledger.lateFee > 0
      ? `<span class="late-fee-badge">+ค่าปรับ ${ledger.lateFee.toLocaleString("th-TH")}฿${ledger.daysLate ? ` (${ledger.daysLate} วัน)` : ""}</span>`
      : "";

    let extraNoteHtml = "";
    if (ledger.paid && rec?.approvedAt) {
      extraNoteHtml = `<div class="month-row-meta-note is-approved">อนุมัติเมื่อ ${escapeHtml(formatThaiDate(rec.approvedAt))}</div>`;
    } else if (!ledger.paid && ledger.reviewStatus === "rejected" && rec?.rejectReason) {
      extraNoteHtml = `<div class="month-row-meta-note is-rejected">เหตุผลที่ปฏิเสธ: ${escapeHtml(rec.rejectReason)}</div>`;
    }

    const left = document.createElement("div");
    left.className = "month-row-left";
    left.innerHTML = `<div class="month-row-label">${escapeHtml(m.label || m.id)}${lateBadge}</div>` +
      `<div class="month-row-amount">ต้องชำระ: ${ledger.totalDue.toLocaleString("th-TH")} บาท (คงเหลือ: ${ledger.remainingBalance.toLocaleString("th-TH")} บาท)${dueLabel}</div>` +
      extraNoteHtml;
    row.appendChild(left);

    const right = document.createElement("div");
    right.className = "month-row-right";

    if (rec?.slipUrl && rec.slipUrl.startsWith("https://")) {
      const slipBtn = document.createElement("button");
      slipBtn.type = "button";
      slipBtn.className = "btn-row-action";
      slipBtn.textContent = "🖼 ดูสลิป";
      slipBtn.addEventListener("click", () => {
        openMediaLightbox({
          title: `สลิป — ${m.label || m.id}`,
          subtitle: `สถานะ: ${labelText}`,
          imgSrc: rec.slipUrl,
          externalUrl: rec.slipUrl
        });
      });
      right.appendChild(slipBtn);
    }

    if (!terminated && !ledger.paid && ledger.reviewStatus !== "pending" && ledger.remainingBalance > 0) {
      const payBtn = document.createElement("button");
      payBtn.type = "button";
      payBtn.className = "btn-row-action is-pay";
      payBtn.textContent = "เลือกชำระ";
      payBtn.addEventListener("click", () => selectMonthForPayment(m.id));
      right.appendChild(payBtn);
    }

    const pill = document.createElement("span");
    pill.className = `month-row-pill ${pillMeta.cls}`;
    pill.textContent = labelText;
    right.appendChild(pill);

    row.appendChild(right);
    monthsList.appendChild(row);
  });
}

function populateMonthPicker(months, statusByMonth) {
  payableMonthsList = months
    .map((m) => ({ m, ledger: getLedgerInfo(m, statusByMonth[m.id]) }))
    .filter(({ ledger }) => !ledger.paid && ledger.reviewStatus !== "pending" && ledger.remainingBalance > 0)
    .map(({ m, ledger }) => ({ ...m, ...ledger }));

  // Sort chronological (oldest unpaid month first)
  payableMonthsList.sort((a, b) => a.id.localeCompare(b.id));

  monthSelect.innerHTML = "";

  if (terminated) return;

  if (payableMonthsList.length === 0) {
    const opt = document.createElement("option");
    opt.textContent = "ไม่มีเดือนที่ต้องชำระ";
    monthSelect.appendChild(opt);
    disableUploadUi();
    updatePaymentSummary();
    return;
  }

  payableMonthsList.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    const lateText = m.lateFee > 0 ? ` รวมปรับ +${m.lateFee}` : "";
    opt.textContent = `${m.label || m.id} (ค้างชำระ ${m.remainingBalance.toLocaleString("th-TH")} บาท${lateText})`;
    monthSelect.appendChild(opt);
  });

  if (!initialMonthQueryHandled) {
    initialMonthQueryHandled = true;
    try {
      const requestedMonth = new URLSearchParams(window.location.search).get("month");
      if (requestedMonth && payableMonthsList.some((m) => m.id === requestedMonth)) {
        monthSelect.value = requestedMonth;
        if (optFull) optFull.checked = true;
      }
    } catch (_) {}
  }

  monthSelect.disabled = false;
  installmentAmountInput.disabled = false;
  fileInput.disabled = false;
  if (chooseBtn) {
    chooseBtn.style.pointerEvents = "";
    chooseBtn.style.opacity = "";
  }

  updatePaymentOptionUi();
}

function getSelectedPaymentMode() {
  if (optInstallment.checked) return "installment";
  if (optAll.checked) return "all";
  return "full";
}

function updatePaymentOptionUi() {
  const mode = getSelectedPaymentMode();

  optFullLabel.classList.toggle("active", mode === "full");
  optInstallmentLabel.classList.toggle("active", mode === "installment");
  optAllLabel.classList.toggle("active", mode === "all");

  if (mode === "full") {
    monthSelectGroup.style.display = "flex";
    installmentGroup.style.display = "none";
  } else if (mode === "installment") {
    monthSelectGroup.style.display = "flex";
    installmentGroup.style.display = "flex";
  } else if (mode === "all") {
    monthSelectGroup.style.display = "none";
    installmentGroup.style.display = "none";
  }

  updatePaymentSummary();
  syncInstallmentValidation(false);
}

function updatePaymentSummary() {
  const mode = getSelectedPaymentMode();
  let payAmount = 0;
  let remainingAmount = 0;
  let relevantLateFee = 0;

  if (payableMonthsList.length === 0) {
    summaryPayAmount.textContent = "0.00 บาท";
    summaryRemainingAmount.textContent = "0.00 บาท";
    if (summaryLateFeeRow) summaryLateFeeRow.style.display = "none";
    if (optFullPrice) optFullPrice.textContent = "";
    if (optAllPrice) optAllPrice.textContent = "";
    return;
  }

  const selectedMonthId = monthSelect.value;
  const currentMonth = payableMonthsList.find((m) => m.id === selectedMonthId) || payableMonthsList[0];
  const allTotal = payableMonthsList.reduce((sum, m) => sum + m.remainingBalance, 0);

  if (optFullPrice && currentMonth) {
    optFullPrice.textContent = `฿${currentMonth.remainingBalance.toLocaleString("th-TH")}`;
  }
  if (optAllPrice) {
    optAllPrice.textContent = `฿${allTotal.toLocaleString("th-TH")}`;
  }

  if (installmentAmountInput && currentMonth) {
    installmentAmountInput.max = String(currentMonth.remainingBalance);
    if (installmentHint) {
      installmentHint.textContent = `ระบุได้ตั้งแต่ 1 ถึง ${currentMonth.remainingBalance.toLocaleString("th-TH")} บาท (${currentMonth.label || currentMonth.id})`;
    }
  }

  if (mode === "full") {
    payAmount = currentMonth ? currentMonth.remainingBalance : 0;
    relevantLateFee = currentMonth ? currentMonth.lateFee : 0;
    remainingAmount = 0;
    summaryRemainingRow.style.display = "flex";
  } else if (mode === "installment") {
    const targetRem = currentMonth ? currentMonth.remainingBalance : 0;
    relevantLateFee = currentMonth ? currentMonth.lateFee : 0;
    const inputVal = parseFloat(installmentAmountInput.value) || 0;
    payAmount = Math.max(0, Math.min(inputVal, targetRem));
    remainingAmount = Math.max(0, targetRem - payAmount);
    summaryRemainingRow.style.display = "flex";
  } else if (mode === "all") {
    payAmount = allTotal;
    relevantLateFee = payableMonthsList.reduce((sum, m) => sum + (m.lateFee || 0), 0);
    remainingAmount = 0;
    summaryRemainingRow.style.display = "flex";
  }

  if (summaryLateFeeRow && summaryLateFeeAmount) {
    if (relevantLateFee > 0) {
      summaryLateFeeRow.style.display = "flex";
      summaryLateFeeAmount.textContent = `+${relevantLateFee.toLocaleString("th-TH", { minimumFractionDigits: 2 })} บาท`;
    } else {
      summaryLateFeeRow.style.display = "none";
    }
  }

  summaryPayAmount.textContent = `${payAmount.toLocaleString("th-TH", { minimumFractionDigits: 2 })} บาท`;
  summaryRemainingAmount.textContent = `${remainingAmount.toLocaleString("th-TH", { minimumFractionDigits: 2 })} บาท`;
}

[optFull, optInstallment, optAll].forEach((radio) => {
  radio.addEventListener("change", updatePaymentOptionUi);
});

monthSelect.addEventListener("change", () => {
  updatePaymentSummary();
  syncInstallmentValidation(false);
});

if (user) {
  (async () => {
    if (typeof auth.authStateReady === "function") {
      await auth.authStateReady();
    }
    await loadMonthsAndStatus();
  })();
}

function handleSelectedFile(file) {
  statusText.textContent = "";
  statusText.className = "status-text";

  if (!file) {
    selectedFile = null;
    fileInput.value = "";
    fileNameLabel.textContent = "ยังไม่ได้เลือกไฟล์";
    previewWrap.classList.remove("show");
    previewImg.removeAttribute("src");
    sendBtn.disabled = true;
    return;
  }

  if (!file.type.startsWith("image/")) {
    statusText.textContent = "กรุณาเลือกไฟล์รูปภาพเท่านั้น";
    statusText.className = "status-text error";
    fileInput.value = "";
    selectedFile = null;
    previewWrap.classList.remove("show");
    sendBtn.disabled = true;
    return;
  }

  const MAX_BYTES = 10 * 1024 * 1024;
  if (file.size > MAX_BYTES) {
    statusText.textContent = "ไฟล์ใหญ่เกินไป (สูงสุด 10MB) กรุณาเลือกไฟล์อื่น";
    statusText.className = "status-text error";
    fileInput.value = "";
    selectedFile = null;
    previewWrap.classList.remove("show");
    sendBtn.disabled = true;
    return;
  }

  selectedFile = file;
  const sizeKb = Math.round(file.size / 1024);
  fileNameLabel.textContent = `${file.name || "slip.png"} (${sizeKb.toLocaleString("th-TH")} KB)`;
  sendBtn.disabled = terminated || payableMonthsList.length === 0;

  // Use FileReader data: URL (strict CSP img-src allows data:, not blob:)
  const reader = new FileReader();
  reader.onload = (e) => {
    previewImg.src = e.target.result;
    previewWrap.classList.add("show");
  };
  reader.readAsDataURL(file);
}

if (clearFileBtn) {
  clearFileBtn.addEventListener("click", () => {
    handleSelectedFile(null);
  });
}

async function compressSlipImage(file) {
  const TARGET_BYTES = 350 * 1024;
  if (!file || file.size <= TARGET_BYTES) return file;

  let drawable = null;
  let width = 0;
  let height = 0;

  try {
    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(file);
      drawable = bitmap;
      width = bitmap.width;
      height = bitmap.height;
    } else {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = dataUrl;
      });
      drawable = img;
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
    }

    const MAX_DIM = 1600;
    const scale = Math.min(1, MAX_DIM / Math.max(width || 1, height || 1));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(drawable, 0, 0, targetW, targetH);

    if (typeof drawable.close === "function") {
      drawable.close();
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob || blob.size >= file.size) return file;

    const baseName = (file.name || "slip").replace(/\.[^.]+$/, "");
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch (err) {
    console.warn("Image compression skipped:", err);
    return file;
  }
}

fileInput.addEventListener("change", () => {
  handleSelectedFile(fileInput.files[0]);
});

if (slipDropZone) {
  slipDropZone.addEventListener("dragover", (e) => {
    if (terminated || payableMonthsList.length === 0) return;
    e.preventDefault();
    slipDropZone.classList.add("dragover");
  });

  slipDropZone.addEventListener("dragleave", () => {
    slipDropZone.classList.remove("dragover");
  });

  slipDropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    slipDropZone.classList.remove("dragover");
    if (terminated || payableMonthsList.length === 0) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) handleSelectedFile(file);
  });
}

window.addEventListener("paste", (e) => {
  if (terminated || payableMonthsList.length === 0) return;
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type && item.type.startsWith("image/")) {
      const blob = item.getAsFile();
      if (blob) {
        const pastedFile = new File([blob], `pasted-slip-${Date.now()}.png`, { type: blob.type });
        handleSelectedFile(pastedFile);
        break;
      }
    }
  }
});

sendBtn.addEventListener("click", async () => {
  if (!selectedFile || !user) return;

  const mode = getSelectedPaymentMode();

  if (payableMonthsList.length === 0) {
    statusText.textContent = "ไม่มีเดือนที่ต้องชำระ";
    statusText.className = "status-text error";
    return;
  }

  let targetMonthId = monthSelect.value;
  if (mode === "all") {
    targetMonthId = payableMonthsList[0].id;
  }

  if (!targetMonthId) {
    statusText.textContent = "กรุณาเลือกเดือนที่จะชำระ";
    statusText.className = "status-text error";
    return;
  }

  const selectedMonth = payableMonthsList.find((m) => m.id === targetMonthId) || payableMonthsList[0];
  let amountPaid = 0;

  if (mode === "full") {
    amountPaid = selectedMonth.remainingBalance;
  } else if (mode === "installment") {
    installmentTouched = true;
    amountPaid = parseFloat(installmentAmountInput.value) || 0;
    if (amountPaid <= 0 || amountPaid > selectedMonth.remainingBalance) {
      syncInstallmentValidation(true);
      installmentAmountInput.focus();
      statusText.textContent = amountPaid <= 0
        ? "กรุณาระบุจำนวนเงินผ่อนชำระที่ถูกต้อง (มากกว่า 0 บาท)"
        : `จำนวนเงินผ่อนชำระต้องไม่เกินยอดค้างชำระ (${selectedMonth.remainingBalance} บาท)`;
      statusText.className = "status-text error";
      return;
    }
  } else if (mode === "all") {
    amountPaid = payableMonthsList.reduce((sum, m) => sum + m.remainingBalance, 0);
  }

  if (amountPaid <= 0) {
    statusText.textContent = "จำนวนเงินชำระต้องมากกว่า 0 บาท";
    statusText.className = "status-text error";
    return;
  }

  sendBtn.disabled = true;
  sendBtn.textContent = "กำลังส่ง...";
  statusText.textContent = "";
  statusText.className = "status-text";

  try {
    sendBtn.textContent = "กำลังเตรียมรูปภาพ...";
    const [fileToUpload, slipHash] = await Promise.all([
      compressSlipImage(selectedFile),
      computeFileSha256Hex(selectedFile)
    ]);

    sendBtn.textContent = "กำลังส่ง...";
    await ensureSignedInAsNuid(user.id);
    let idToken = await auth.currentUser.getIdToken();

    let signRes = await fetch("/api/sign-upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ nuid: user.id, monthId: targetMonthId })
    });

    if (signRes.status === 401 || signRes.status === 403) {
      idToken = await auth.currentUser.getIdToken(true);
      signRes = await fetch("/api/sign-upload", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ nuid: user.id, monthId: targetMonthId })
      });
    }

    if (!signRes.ok) {
      const errBody = await signRes.json().catch(() => ({}));
      throw new Error(errBody.error || "Could not start upload");
    }

    const { timestamp, signature, publicId, apiKey, cloudName } = await signRes.json();

    const formData = new FormData();
    formData.append("file", fileToUpload);
    formData.append("api_key", apiKey);
    formData.append("timestamp", timestamp);
    formData.append("signature", signature);
    formData.append("public_id", publicId);
    formData.append("overwrite", "false");

    const uploadRes = await fetch(
      `https://api.cloudinary.com/v1_1/${cloudName || CLOUDINARY_CLOUD_NAME}/image/upload`,
      { method: "POST", body: formData }
    );

    if (!uploadRes.ok) {
      const errBody = await uploadRes.json().catch(() => ({}));
      throw new Error(errBody.error?.message || "Upload failed");
    }

    const result = await uploadRes.json();
    const slipUrl = result.secure_url;

    let submitRes = await fetch("/api/submit-slip", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        nuid: user.id,
        monthId: targetMonthId,
        paymentMode: mode,
        amountPaid,
        fileName: fileToUpload.name,
        slipUrl,
        slipPublicId: result.public_id,
        slipHash
      })
    });

    if (submitRes.status === 401 || submitRes.status === 403) {
      idToken = await auth.currentUser.getIdToken(true);
      submitRes = await fetch("/api/submit-slip", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          nuid: user.id,
          monthId: targetMonthId,
          paymentMode: mode,
          amountPaid,
          fileName: fileToUpload.name,
          slipUrl,
          slipPublicId: result.public_id,
          slipHash
        })
      });
    }

    if (!submitRes.ok) {
      const errBody = await submitRes.json().catch(() => ({}));
      throw new Error(errBody.error || "Submit failed");
    }

    statusText.textContent = `ส่ง "${selectedFile.name}" (จำนวน ${amountPaid.toLocaleString("th-TH")} บาท) แล้ว รอผู้ดูแลระบบตรวจสอบ`;
    statusText.className = "status-text success";

    fileInput.value = "";
    installmentAmountInput.value = "";
    installmentTouched = false;
    selectedFile = null;
    fileNameLabel.textContent = "ยังไม่ได้เลือกไฟล์";
    previewWrap.classList.remove("show");
    previewImg.removeAttribute("src");
    await loadMonthsAndStatus();
  } catch (err) {
    console.error("Upload failed:", err);
    statusText.textContent = err.message && err.message.includes("already")
      ? err.message
      : "อัปโหลดไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
    statusText.className = "status-text error";
  } finally {
    sendBtn.textContent = "ส่งหลักฐานการชำระเงิน";
    sendBtn.disabled = !selectedFile || terminated || payableMonthsList.length === 0;
  }
});

/* ------------------------------------------------------------
   3) Copy Account Number to Clipboard
------------------------------------------------------------ */
const btnCopy = document.getElementById("btnCopyNumber");
const bankAccountNumber = document.getElementById("bankAccountNumber");
const copyTooltip = document.getElementById("copyTooltip");

if (btnCopy && bankAccountNumber && copyTooltip) {
  btnCopy.addEventListener("click", async () => {
    const cleanNumber = bankAccountNumber.textContent.replace(/-/g, "");
    try {
      await navigator.clipboard.writeText(cleanNumber);
      copyTooltip.textContent = "คัดลอกสำเร็จ!";
      copyTooltip.classList.add("copied");
      btnCopy.style.color = "#10b981";
      btnCopy.style.borderColor = "rgba(16, 185, 129, 0.5)";
      btnCopy.style.backgroundColor = "rgba(16, 185, 129, 0.1)";

      setTimeout(() => {
        copyTooltip.textContent = "คัดลอก";
        copyTooltip.classList.remove("copied");
        btnCopy.style.color = "";
        btnCopy.style.borderColor = "";
        btnCopy.style.backgroundColor = "";
      }, 2000);
    } catch (err) {
      console.error("Failed to copy text:", err);
      const textarea = document.createElement("textarea");
      textarea.value = cleanNumber;
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand("copy");
        copyTooltip.textContent = "คัดลอกสำเร็จ!";
        copyTooltip.classList.add("copied");
        setTimeout(() => {
          copyTooltip.textContent = "คัดลอก";
          copyTooltip.classList.remove("copied");
        }, 2000);
      } catch (fallbackErr) {
        copyTooltip.textContent = "คัดลอกไม่สำเร็จ";
      }
      document.body.removeChild(textarea);
    }
  });
}

/* ------------------------------------------------------------
   4) Download QR Code Image
------------------------------------------------------------ */
const btnDownloadQr = document.getElementById("btnDownloadQr");
const downloadQrLabel = document.getElementById("downloadQrLabel");

if (btnDownloadQr && downloadQrLabel) {
  btnDownloadQr.addEventListener("click", async (e) => {
    e.preventDefault();
    const qrUrl = btnDownloadQr.getAttribute("href") || "../assets/qr-promptpay.jpg";
    const fileName = btnDownloadQr.getAttribute("download") || "CPE33-PromptPay-QR.jpg";

    try {
      const response = await fetch(qrUrl);
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);

      const tempLink = document.createElement("a");
      tempLink.href = blobUrl;
      tempLink.download = fileName;
      document.body.appendChild(tempLink);
      tempLink.click();
      document.body.removeChild(tempLink);
      URL.revokeObjectURL(blobUrl);

      const origText = downloadQrLabel.textContent;
      downloadQrLabel.textContent = "บันทึกเรียบร้อย!";
      btnDownloadQr.classList.add("downloaded");
      setTimeout(() => {
        downloadQrLabel.textContent = origText;
        btnDownloadQr.classList.remove("downloaded");
      }, 2000);
    } catch (err) {
      console.warn("Direct blob download failed, falling back to window.open:", err);
      const fallbackLink = document.createElement("a");
      fallbackLink.href = qrUrl;
      fallbackLink.download = fileName;
      fallbackLink.target = "_blank";
      document.body.appendChild(fallbackLink);
      fallbackLink.click();
      document.body.removeChild(fallbackLink);
    }
  });
}
