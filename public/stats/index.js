/* ------------------------------------------------------------
   1) Sync this page to whichever Nu ID logged in (same session
      key the login page + home page use), e.g. "69360303"
------------------------------------------------------------ */
import { doc, getDoc, collection, getDocs } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-firestore.js";
import { signOut } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";
import { db, auth } from "../firebase.js";
import { ensureSignedInAsNuid, clearActivity } from "../auth-session.js";
import { computeMonthLedger, formatThaiDate, escapeHtml } from "../dues-ledger.js";

const STATUS_META = {
  normal: {
    label: "ชำระครบแล้ว",
    pillClass: "status-normal",
    cardClass: "card-normal"
  },
  termination: {
    label: "พ้นสภาพ",
    pillClass: "status-termination",
    cardClass: "card-termination"
  },
  partial: {
    label: "ผ่อนจ่าย",
    pillClass: "status-partial",
    cardClass: "card-partial"
  },
  unpaid: {
    label: "ค้างชำระ",
    pillClass: "status-unpaid",
    cardClass: "card-unpaid"
  },
  pending: {
    label: "รอตรวจสอบ",
    pillClass: "status-pending",
    cardClass: "card-pending"
  }
};

const MONTH_PILL_META = {
  paid: { label: "จ่ายแล้ว", pillClass: "status-normal", toneClass: "status-tone-paid" },
  pending: { label: "รอตรวจสอบ", pillClass: "status-pending", toneClass: "status-tone-pending" },
  partial: { label: "ผ่อนจ่าย", pillClass: "status-partial", toneClass: "status-tone-partial" },
  unpaid: { label: "ยังไม่จ่าย", pillClass: "status-unpaid", toneClass: "status-tone-unpaid" },
  rejected: { label: "ถูกปฏิเสธ", pillClass: "status-rejected", toneClass: "status-tone-rejected" }
};

const raw = sessionStorage.getItem("cpe33_user");

if (!raw) {
  window.location.href = "../index.html";
} else {
  const user = JSON.parse(raw);

  document.getElementById("greeting").textContent = `สวัสดี, ${user.name}`;
  document.getElementById("userName").textContent = user.name;
  document.getElementById("userEmail").textContent = user.email;
  const nuidBadge = document.getElementById("detailNuidBadge");
  if (nuidBadge) nuidBadge.textContent = `รหัสนิสิต: ${user.id}`;
  document.getElementById("detailNuid").textContent = `รหัสนิสิต ${user.id}`;

  const avatarEl = document.getElementById("userAvatar") || document.querySelector(".avatar-placeholder");
  if (avatarEl) {
    const initial = user.name ? user.name.trim()[0].toUpperCase() : "?";
    if (user.photoURL) {
      avatarEl.innerHTML = "";
      const img = document.createElement("img");
      img.className = "avatar-img";
      img.src = user.photoURL;
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:50%;";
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

  const statusCard = document.getElementById("statusCard");
  const statusBadge = document.getElementById("statusBadge");
  const statusNote = document.getElementById("statusNote");
  const slipLink = document.getElementById("slipLink");
  const payNowBtn = document.getElementById("payNowBtn");
  const headerActionBtn = document.getElementById("headerActionBtn");
  const detailPaid = document.getElementById("detailPaid");
  const detailPaidBarFill = document.getElementById("detailPaidBarFill");
  const detailPaidSub = document.getElementById("detailPaidSub");
  const detailTotalPaid = document.getElementById("detailTotalPaid");
  const detailTotalPaidSub = document.getElementById("detailTotalPaidSub");
  const detailRemaining = document.getElementById("detailRemaining");
  const detailRemainingSub = document.getElementById("detailRemainingSub");
  const kpiDueCard = document.getElementById("kpiDueCard");
  const kpiStudentCard = document.getElementById("kpiStudentCard");
  const detailStudentStatus = document.getElementById("detailStudentStatus");
  const rejectedAlertBanner = document.getElementById("rejectedAlertBanner");
  const cohortAnnouncementBanner = document.getElementById("cohortAnnouncementBanner");
  const monthsHint = document.getElementById("monthsHint");
  const monthsFilterToolbar = document.getElementById("monthsFilterToolbar");
  const monthsList = document.getElementById("monthsList");

  const slipLightbox = document.getElementById("slipLightbox");
  const slipLightboxTitle = document.getElementById("slipLightboxTitle");
  const slipLightboxSub = document.getElementById("slipLightboxSub");
  const slipLightboxImg = document.getElementById("slipLightboxImg");
  const slipLightboxOpenTab = document.getElementById("slipLightboxOpenTab");
  const slipLightboxClose = document.getElementById("slipLightboxClose");
  const slipLightboxCloseBtn = document.getElementById("slipLightboxCloseBtn");

  const ANNOUNCEMENT_CACHE_KEY = "cpe33_announcement_cache";
  const ANNOUNCEMENT_CACHE_TTL_MS = 5 * 60_000;
  const MONTHS_CACHE_KEY = "cpe33_months_cache";
  const MONTHS_CACHE_TTL_MS = 5 * 60_000;
  const BATCH_PROGRESS_CACHE_KEY = "cpe33_batch_progress_cache";
  const BATCH_PROGRESS_CACHE_TTL_MS = 2 * 60_000;

  function openSlipLightbox({ title, subtitle, slipUrl }) {
    if (!slipLightbox || !slipLightboxImg || !slipUrl) return;
    if (slipLightboxTitle) slipLightboxTitle.textContent = title || "หลักฐานการชำระเงิน";
    if (slipLightboxSub) slipLightboxSub.textContent = subtitle || "";
    slipLightboxImg.src = slipUrl;
    if (slipLightboxOpenTab) slipLightboxOpenTab.href = slipUrl;
    if (typeof slipLightbox.showModal === "function" && !slipLightbox.open) {
      slipLightbox.showModal();
    }
  }

  if (slipLightbox) {
    if (slipLightboxClose) slipLightboxClose.addEventListener("click", () => slipLightbox.close());
    if (slipLightboxCloseBtn) slipLightboxCloseBtn.addEventListener("click", () => slipLightbox.close());
    slipLightbox.addEventListener("close", () => {
      if (slipLightboxImg) slipLightboxImg.src = "";
    });

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      slipLightbox.addEventListener("click", (event) => {
        if (event.target !== slipLightbox) return;
        const rect = slipLightbox.getBoundingClientRect();
        const inside = (
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width
        );
        if (!inside) slipLightbox.close();
      });
    }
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
      const currentUser = auth.currentUser;
      if (!currentUser) return;
      const token = await currentUser.getIdToken();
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

  function getLedgerInfo(m, record) {
    return computeMonthLedger(m, record);
  }

  function computeOverallStatus(months, statusByMonth) {
    if (months.length === 0) return "normal";
    const ledgers = months.map((m) => getLedgerInfo(m, statusByMonth[m.id]));
    if (ledgers.every((l) => l.paid)) return "normal";
    if (ledgers.some((l) => !l.paid && l.reviewStatus === "pending")) return "pending";
    if (ledgers.some((l) => !l.paid && l.paidAmount > 0)) return "partial";
    return "unpaid";
  }

  function getMonthStateKey(ledger) {
    if (ledger.paid) return "paid";
    if (ledger.reviewStatus === "pending") return "pending";
    if (ledger.paidAmount > 0) return "partial";
    if (ledger.reviewStatus === "rejected") return "rejected";
    return "unpaid";
  }

  function buildStatusNote(overall, monthsCount, summary) {
    if (overall === "termination") {
      return "สถานะนิสิตของคุณถูกตั้งเป็น \"พ้นสภาพ\" หากคิดว่าไม่ถูกต้อง กรุณาติดต่อผู้ดูแลระบบ";
    }
    if (monthsCount === 0) {
      return "ยังไม่มีรอบเก็บเงินรายเดือนที่เปิดไว้ในขณะนี้";
    }
    if (overall === "normal") {
      return `ชำระค่าบำรุงรุ่นครบทั้ง ${monthsCount} เดือนแล้ว ไม่มียอดค้างชำระ`;
    }
    if (overall === "pending") {
      return `ได้รับสลิปของคุณแล้ว กำลังรอผู้ดูแลระบบตรวจสอบ (${summary.pendingCount} เดือน)`;
    }
    if (overall === "partial") {
      return `คุณมียอดผ่อนชำระค้างอยู่ ${summary.partialCount} เดือน (คงเหลือรวม ฿${summary.totalRemaining.toLocaleString("th-TH")}) กรุณาอัปโหลดสลิปส่วนที่เหลือที่หน้าหลัก`;
    }
    const unpaidMonthsTotal = summary.unpaidOnlyCount + summary.rejectedCount;
    return `คุณมียอดค้างชำระ ${unpaidMonthsTotal} เดือน รวม ฿${summary.totalRemaining.toLocaleString("th-TH")} กรุณาโอนและอัปโหลดสลิปที่หน้าหลัก`;
  }

  function loadStatsData() {
    const cachedMonths = readSessionCache(MONTHS_CACHE_KEY);
    ensureSignedInAsNuid(user.id)
      .then(() => {
        loadCohortAnnouncement();
        return Promise.all([
          getDoc(doc(db, "payments", user.id)),
          Array.isArray(cachedMonths) ? Promise.resolve(null) : getDocs(collection(db, "months")),
          getDocs(collection(db, "payments", user.id, "months")),
          fetchLiveBatchProgress()
        ]);
      })
      .then(([paymentSnap, monthsSnap, monthlySnap, liveBatchMonths]) => {
        const payment = paymentSnap.exists() ? paymentSnap.data() : null;
        const override = payment && payment.studentStatus === "termination" ? "termination" : null;

        let months;
        if (Array.isArray(cachedMonths)) {
          months = cachedMonths.slice().sort((a, b) => b.id.localeCompare(a.id));
        } else {
          months = monthsSnap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => b.id.localeCompare(a.id));
          writeSessionCache(MONTHS_CACHE_KEY, months, MONTHS_CACHE_TTL_MS);
        }

        const statusByMonth = {};
        monthlySnap.docs.forEach((d) => {
          statusByMonth[d.id] = d.data();
        });

        let paidCount = 0;
        let pendingCount = 0;
        let partialCount = 0;
        let unpaidOnlyCount = 0;
        let rejectedCount = 0;
        let totalRemaining = 0;
        let totalLateFee = 0;
        let totalPaidAmount = 0;
        let totalDueAll = 0;

        months.forEach((m) => {
          const l = getLedgerInfo(m, statusByMonth[m.id]);
          totalDueAll += l.totalDue;
          totalPaidAmount += l.paidAmount;
          totalRemaining += l.remainingBalance;
          if (!l.paid) totalLateFee += l.lateFee;

          const stateKey = getMonthStateKey(l);
          if (stateKey === "paid") paidCount += 1;
          else if (stateKey === "pending") pendingCount += 1;
          else if (stateKey === "partial") partialCount += 1;
          else if (stateKey === "rejected") rejectedCount += 1;
          else unpaidOnlyCount += 1;
        });

        const summary = {
          paidCount,
          pendingCount,
          partialCount,
          unpaidOnlyCount,
          rejectedCount,
          totalRemaining,
          totalLateFee,
          totalPaidAmount,
          totalDueAll
        };

        const overall = override || computeOverallStatus(months, statusByMonth);
        const meta = STATUS_META[overall] || STATUS_META.unpaid;

        statusBadge.textContent = meta.label;
        statusBadge.className = `status-pill ${meta.pillClass}`;
        statusCard.className = `status-card ${meta.cardClass}`;
        statusNote.textContent = buildStatusNote(overall, months.length, summary);

        if (payNowBtn) {
          const needsPayment = !override && (overall === "unpaid" || overall === "partial");
          payNowBtn.style.display = needsPayment ? "inline-flex" : "none";
        }
        if (headerActionBtn && override === "termination") {
          headerActionBtn.style.display = "none";
        }

        // Student Enrollment Status KPI (strictly enrollment, never payment status)
        if (detailStudentStatus) {
          if (override === "termination") {
            detailStudentStatus.textContent = "พ้นสภาพ";
            detailStudentStatus.className = "s-kpi-val is-term";
            if (kpiStudentCard) kpiStudentCard.classList.add("is-term");
          } else {
            detailStudentStatus.textContent = "ปกติ";
            detailStudentStatus.className = "s-kpi-val is-clear";
            if (kpiStudentCard) kpiStudentCard.classList.remove("is-term");
          }
        }

        // Monthly Progress KPI
        detailPaid.textContent = months.length ? `${paidCount} / ${months.length} เดือน` : "0 / 0 เดือน";
        if (detailPaidBarFill) {
          const monthPct = months.length ? Math.round((paidCount / months.length) * 100) : 0;
          detailPaidBarFill.style.width = `${monthPct}%`;
        }
        if (detailPaidSub) {
          if (months.length === 0) {
            detailPaidSub.textContent = "ยังไม่มีรอบเก็บเงิน";
          } else if (paidCount === months.length) {
            detailPaidSub.textContent = "ครบทุกเดือนแล้ว ✓";
          } else {
            const remParts = [];
            if (unpaidOnlyCount + rejectedCount > 0) remParts.push(`ค้าง ${unpaidOnlyCount + rejectedCount} เดือน`);
            if (partialCount > 0) remParts.push(`ผ่อนจ่าย ${partialCount} เดือน`);
            if (pendingCount > 0) remParts.push(`รอตรวจ ${pendingCount} เดือน`);
            detailPaidSub.textContent = remParts.join(" · ") || "กำลังตรวจสอบ";
          }
        }

        // Total Paid KPI
        if (detailTotalPaid && detailTotalPaidSub) {
          detailTotalPaid.textContent = `฿${totalPaidAmount.toLocaleString("th-TH")}`;
          const paidAmtPct = totalDueAll > 0 ? Math.min(100, Math.round((totalPaidAmount / totalDueAll) * 100)) : (months.length > 0 ? 100 : 0);
          detailTotalPaidSub.textContent = totalDueAll > 0
            ? `${paidAmtPct}% ของยอดรวม ฿${totalDueAll.toLocaleString("th-TH")}`
            : "ไม่มียอดเรียกเก็บ";
        }

        // Remaining Due KPI
        if (detailRemaining && detailRemainingSub) {
          if (override === "termination") {
            detailRemaining.textContent = "-";
            detailRemaining.className = "s-kpi-val";
            detailRemainingSub.textContent = "บัญชีพ้นสภาพ";
            if (kpiDueCard) kpiDueCard.classList.remove("is-clear");
          } else {
            detailRemaining.textContent = `฿${totalRemaining.toLocaleString("th-TH")}`;
            detailRemaining.className = `s-kpi-val ${totalRemaining > 0 ? "is-due" : "is-clear"}`;
            if (kpiDueCard) kpiDueCard.classList.toggle("is-clear", totalRemaining === 0);
            if (totalRemaining === 0) {
              detailRemainingSub.textContent = pendingCount > 0 ? `รอตรวจสอบสลิป ${pendingCount} เดือน` : "ไม่มียอดค้างชำระ ✓";
            } else {
              detailRemainingSub.textContent = totalLateFee > 0
                ? `รวมค่าปรับล่าช้า +฿${totalLateFee.toLocaleString("th-TH")}`
                : "สามารถแนบสลิปได้ที่หน้าหลัก";
            }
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
            rejectedAlertBanner.innerHTML = `
              <div class="rejected-alert-head">
                <div class="rejected-alert-title">⚠️ สลิปถูกปฏิเสธ (${rejectedList.length} เดือน) — กรุณาอัปโหลดใหม่</div>
                ${!override ? `<a href="../student/index.html?month=${encodeURIComponent(rejectedList[0].m.id)}" class="hero-btn hero-btn-pay">อัปโหลดสลิปใหม่ →</a>` : ""}
              </div>
              ${rejectedList.map(({ m, rec }) => `
                <div class="rejected-alert-item">
                  • <strong>${escapeHtml(m.label || m.id)}</strong>${rec.rejectReason ? `: ${escapeHtml(rec.rejectReason)}` : " (ถูกปฏิเสธโดยผู้ดูแลระบบ)"}
                </div>
              `).join("")}
            `;
          }
        }

        const mostRecentWithSlip = months.find((m) => statusByMonth[m.id] && statusByMonth[m.id].slipUrl);
        const topSlipUrl = mostRecentWithSlip ? statusByMonth[mostRecentWithSlip.id].slipUrl : null;
        if (slipLink && topSlipUrl && topSlipUrl.startsWith("https://")) {
          slipLink.style.display = "inline-flex";
          slipLink.onclick = () => {
            openSlipLightbox({
              title: `สลิปล่าสุด — ${mostRecentWithSlip.label || mostRecentWithSlip.id}`,
              subtitle: `รหัสนิสิต ${user.id}`,
              slipUrl: topSlipUrl
            });
          };
        }

        renderBatchProgress(months, liveBatchMonths);
        renderMonthsList(months, statusByMonth, override === "termination");
      })
      .catch((err) => {
        console.error("Failed to load payment status:", err);
        if (err.message === "Session expired due to inactivity" || err.message === "User not signed in") {
          sessionStorage.removeItem("cpe33_user");
          window.location.href = "../index.html";
          return;
        }
        statusBadge.textContent = "โหลดข้อมูลไม่สำเร็จ";
        statusBadge.className = "status-pill status-unpaid";
        statusCard.className = "status-card card-unpaid";
        statusNote.textContent = "ไม่สามารถโหลดสถานะได้ กรุณาลองรีเฟรชหน้านี้อีกครั้ง";
        detailPaid.textContent = "-";
        detailStudentStatus.textContent = "-";
        monthsHint.textContent = "โหลดข้อมูลไม่สำเร็จ กรุณาลองรีเฟรชหน้านี้อีกครั้ง";
      });
  }

  (async () => {
    if (typeof auth.authStateReady === "function") {
      await auth.authStateReady();
    }
    loadStatsData();
  })();

  // ── Batch Progress Bar (live cohort counts across all active students) ──
  const batchProgressCard = document.getElementById("batchProgressCard");
  const batchProgressTitle = document.getElementById("batchProgressTitle");
  const batchMonthSelect = document.getElementById("batchMonthSelect");
  const batchProgressPct = document.getElementById("batchProgressPct");
  const batchProgressBar = document.getElementById("batchProgressBar");
  const batchProgressFill = document.getElementById("batchProgressFill");
  const batchProgressPendingFill = document.getElementById("batchProgressPendingFill");
  const batchProgressPartialFill = document.getElementById("batchProgressPartialFill");
  const batchProgressSub = document.getElementById("batchProgressSub");
  const batchProgressBreakdown = document.getElementById("batchProgressBreakdown");

  let batchProgressMonths = [];
  let selectedBatchMonthId = null;

  async function fetchLiveBatchProgress() {
    const cached = readSessionCache(BATCH_PROGRESS_CACHE_KEY);
    if (Array.isArray(cached)) return cached;
    try {
      const currentUser = auth.currentUser;
      if (!currentUser) return null;
      let token = await currentUser.getIdToken();
      let res = await fetch("/api/events/list?action=batch-progress", {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.status === 401) {
        token = await currentUser.getIdToken(true);
        res = await fetch("/api/events/list?action=batch-progress", {
          headers: { Authorization: `Bearer ${token}` }
        });
      }
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const result = data && Array.isArray(data.months) ? data.months : null;
      if (result) writeSessionCache(BATCH_PROGRESS_CACHE_KEY, result, BATCH_PROGRESS_CACHE_TTL_MS);
      return result;
    } catch (_) {
      return null;
    }
  }

  function renderSelectedBatchMonth() {
    if (!batchProgressCard || batchProgressMonths.length === 0) {
      if (batchProgressCard) batchProgressCard.style.display = "none";
      return;
    }

    const monthData =
      batchProgressMonths.find((m) => m.id === selectedBatchMonthId) ||
      batchProgressMonths[0];

    if (!monthData || !monthData.totalUsers) {
      batchProgressCard.style.display = "none";
      return;
    }

    const total = Number(monthData.totalUsers) || 0;
    const paid = Number(monthData.paidCount) || 0;
    const pending = Number(monthData.pendingCount) || 0;
    const partial = Number(monthData.partialCount) || 0;
    const unpaid = typeof monthData.unpaidCount === "number"
      ? monthData.unpaidCount
      : Math.max(0, total - paid - pending - partial);

    const paidPct = Math.min(100, Math.max(0, Math.round((paid / total) * 100)));
    const pendingPct = Math.min(100 - paidPct, Math.max(0, Math.round((pending / total) * 100)));
    const partialPct = Math.min(100 - paidPct - pendingPct, Math.max(0, Math.round((partial / total) * 100)));
    const monthLabel = monthData.label || monthData.id;

    batchProgressTitle.textContent = "📊 ความคืบหน้าของรุ่น";
    batchProgressPct.textContent = `${paidPct}%`;
    if (batchProgressBar) batchProgressBar.setAttribute("aria-valuenow", String(paidPct));

    const notYetComplete = Math.max(0, total - paid);
    const tailText = (pending === 0 && partial === 0)
      ? `ยังไม่จ่าย ${unpaid} คน`
      : `ยังไม่ครบ ${notYetComplete} คน`;
    batchProgressSub.textContent = `${monthLabel} · จ่ายแล้ว ${paid} / ${total} คน · ${tailText}`;

    if (batchProgressBreakdown) {
      const chips = [
        `<span class="bp-chip bp-chip-paid">✓ จ่ายแล้ว ${paid}</span>`
      ];
      if (pending > 0) chips.push(`<span class="bp-chip bp-chip-pending">⏳ รอตรวจ ${pending}</span>`);
      if (partial > 0) chips.push(`<span class="bp-chip bp-chip-partial">◐ ผ่อนจ่าย ${partial}</span>`);
      chips.push(`<span class="bp-chip bp-chip-unpaid">○ ยังไม่จ่าย ${unpaid}</span>`);
      batchProgressBreakdown.innerHTML = chips.join("");
    }

    requestAnimationFrame(() => {
      batchProgressFill.style.width = paidPct + "%";
      batchProgressFill.classList.remove("warn", "danger");
      if (paidPct < 50) batchProgressFill.classList.add("danger");
      else if (paidPct < 80) batchProgressFill.classList.add("warn");

      if (batchProgressPendingFill) batchProgressPendingFill.style.width = pendingPct + "%";
      if (batchProgressPartialFill) batchProgressPartialFill.style.width = partialPct + "%";
    });

    batchProgressCard.style.display = "flex";
  }

  if (batchMonthSelect) {
    batchMonthSelect.addEventListener("change", () => {
      selectedBatchMonthId = batchMonthSelect.value;
      renderSelectedBatchMonth();
    });
  }

  function renderBatchProgress(months, liveMonths = null) {
    if (!batchProgressCard) return;

    const source = (Array.isArray(liveMonths) && liveMonths.length > 0)
      ? liveMonths
      : (months || []).filter((m) => typeof m.paidCount === "number" && typeof m.totalUsers === "number" && m.totalUsers > 0);

    if (source.length === 0) {
      batchProgressCard.style.display = "none";
      return;
    }

    batchProgressMonths = source;
    if (!selectedBatchMonthId || !batchProgressMonths.some((m) => m.id === selectedBatchMonthId)) {
      selectedBatchMonthId = batchProgressMonths[0].id;
    }

    if (batchMonthSelect) {
      batchMonthSelect.innerHTML = "";
      batchProgressMonths.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.label || m.id;
        batchMonthSelect.appendChild(opt);
      });
      batchMonthSelect.value = selectedBatchMonthId;
      batchMonthSelect.style.display = batchProgressMonths.length > 0 ? "inline-block" : "none";
    }

    renderSelectedBatchMonth();
  }

  let selectedStatsYear = null;
  let selectedStatsStatus = "all";

  function renderMonthsList(months, statusByMonth, isTerminated = false) {
    monthsList.innerHTML = "";
    const tabsBar = document.getElementById("statsYearTabs");
    const statusFilterBar = document.getElementById("statsStatusFilterTabs");

    if (months.length === 0) {
      monthsHint.textContent = "ยังไม่มีเดือนที่เปิดให้ชำระเงิน";
      if (monthsFilterToolbar) monthsFilterToolbar.style.display = "none";
      if (tabsBar) tabsBar.innerHTML = "";
      if (statusFilterBar) statusFilterBar.innerHTML = "";
      return;
    }

    monthsHint.textContent = `ทั้งหมด ${months.length} รอบเดือน`;
    if (monthsFilterToolbar) monthsFilterToolbar.style.display = "flex";

    const years = Array.from(new Set(months.map((m) => String(m.year || m.id.split("-")[0])))).sort().reverse();

    if (!selectedStatsYear || (!years.includes(selectedStatsYear) && selectedStatsYear !== "all")) {
      selectedStatsYear = years[0] || "all";
    }

    if (tabsBar) {
      tabsBar.innerHTML = "";
      if (years.length > 1) {
        const allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = `year-tab-btn ${selectedStatsYear === "all" ? "active" : ""}`;
        allBtn.textContent = "ทั้งหมด";
        allBtn.addEventListener("click", () => {
          selectedStatsYear = "all";
          renderMonthsList(months, statusByMonth, isTerminated);
        });
        tabsBar.appendChild(allBtn);
      }

      years.forEach((yr) => {
        const yrBtn = document.createElement("button");
        yrBtn.type = "button";
        yrBtn.className = `year-tab-btn ${selectedStatsYear === yr ? "active" : ""}`;
        yrBtn.textContent = `ปี ${yr}`;
        yrBtn.addEventListener("click", () => {
          selectedStatsYear = yr;
          renderMonthsList(months, statusByMonth, isTerminated);
        });
        tabsBar.appendChild(yrBtn);
      });
    }

    const yearScopedMonths = months.filter((m) => {
      if (selectedStatsYear === "all") return true;
      const mYr = String(m.year || m.id.split("-")[0]);
      return mYr === selectedStatsYear;
    }).map((m) => {
      const record = statusByMonth[m.id];
      const ledger = getLedgerInfo(m, record);
      const stateKey = getMonthStateKey(ledger);
      return { m, record, ledger, stateKey };
    });

    if (statusFilterBar) {
      statusFilterBar.innerHTML = "";
      const counts = {
        all: yearScopedMonths.length,
        unpaid: yearScopedMonths.filter((x) => x.stateKey === "unpaid" || x.stateKey === "rejected").length,
        partial: yearScopedMonths.filter((x) => x.stateKey === "partial").length,
        pending: yearScopedMonths.filter((x) => x.stateKey === "pending").length,
        paid: yearScopedMonths.filter((x) => x.stateKey === "paid").length
      };
      const filterDefs = [
        { key: "all", label: "ทั้งหมด" },
        { key: "unpaid", label: "ยังไม่จ่าย" },
        { key: "partial", label: "ผ่อนจ่าย" },
        { key: "pending", label: "รอตรวจ" },
        { key: "paid", label: "จ่ายแล้ว" }
      ];
      filterDefs.forEach((f) => {
        if (f.key !== "all" && counts[f.key] === 0) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `filter-pill-btn ${selectedStatsStatus === f.key ? "active" : ""}`;
        btn.textContent = `${f.label} (${counts[f.key]})`;
        btn.addEventListener("click", () => {
          selectedStatsStatus = f.key;
          renderMonthsList(months, statusByMonth, isTerminated);
        });
        statusFilterBar.appendChild(btn);
      });
    }

    const filteredMonths = yearScopedMonths.filter(({ stateKey }) => {
      if (selectedStatsStatus === "all") return true;
      if (selectedStatsStatus === "unpaid") return stateKey === "unpaid" || stateKey === "rejected";
      return stateKey === selectedStatsStatus;
    });

    if (filteredMonths.length === 0) {
      const empty = document.createElement("div");
      empty.className = "months-empty-card";
      empty.textContent = "ไม่มีรายการในตัวกรองที่เลือก";
      monthsList.appendChild(empty);
      return;
    }

    filteredMonths.forEach(({ m, record, ledger, stateKey }) => {
      const pillMeta = MONTH_PILL_META[stateKey] || MONTH_PILL_META.unpaid;
      let pillLabel = pillMeta.label;
      let amountSubtext = `ยอดชำระ ฿${ledger.totalDue.toLocaleString("th-TH")}`;

      if (stateKey === "paid") {
        amountSubtext = `ชำระแล้ว ฿${ledger.totalDue.toLocaleString("th-TH")}`;
      } else if (stateKey === "pending") {
        amountSubtext = `รอตรวจสอบสลิป (฿${ledger.totalDue.toLocaleString("th-TH")})`;
      } else if (stateKey === "partial") {
        pillLabel = `ผ่อนจ่าย (${ledger.paidAmount.toLocaleString("th-TH")}/${ledger.totalDue.toLocaleString("th-TH")})`;
        amountSubtext = `ชำระแล้ว ฿${ledger.paidAmount.toLocaleString("th-TH")} / ฿${ledger.totalDue.toLocaleString("th-TH")} · คงเหลือ ฿${ledger.remainingBalance.toLocaleString("th-TH")}`;
      }

      const card = document.createElement("article");
      card.className = `month-card ${pillMeta.toneClass}`;

      const top = document.createElement("div");
      top.className = "month-card-top";

      const lateBadge = ledger.lateFee > 0
        ? `<span class="late-fee-badge">+ค่าปรับ ${ledger.lateFee.toLocaleString("th-TH")}฿${ledger.daysLate ? ` (${ledger.daysLate} วัน)` : ""}</span>`
        : "";
      const titleEl = document.createElement("div");
      titleEl.className = "month-card-title";
      titleEl.innerHTML = `${escapeHtml(m.label || m.id)}${lateBadge}`;
      top.appendChild(titleEl);

      const pill = document.createElement("span");
      pill.className = `status-pill ${pillMeta.pillClass}`;
      pill.textContent = pillLabel;
      top.appendChild(pill);
      card.appendChild(top);

      const body = document.createElement("div");
      body.className = "month-card-body";

      const amtEl = document.createElement("div");
      amtEl.className = "month-card-amount";
      amtEl.textContent = amountSubtext;
      body.appendChild(amtEl);

      if (stateKey === "partial" && ledger.totalDue > 0) {
        const pct = Math.min(100, Math.round((ledger.paidAmount / ledger.totalDue) * 100));
        const track = document.createElement("div");
        track.className = "month-partial-track";
        const fill = document.createElement("div");
        fill.className = "month-partial-fill";
        fill.style.width = `${pct}%`;
        track.appendChild(fill);
        body.appendChild(track);
      }

      if (ledger.dueDate && !ledger.paid) {
        const dueEl = document.createElement("div");
        dueEl.className = "month-card-sub";
        dueEl.textContent = `ครบกำหนด ${formatThaiDate(ledger.dueDate)}`;
        body.appendChild(dueEl);
      }

      if (ledger.paid && record?.approvedAt) {
        const noteEl = document.createElement("div");
        noteEl.className = "month-row-meta-note is-approved";
        noteEl.textContent = `อนุมัติเมื่อ ${formatThaiDate(record.approvedAt)}`;
        body.appendChild(noteEl);
      } else if (!ledger.paid && ledger.reviewStatus === "rejected" && record?.rejectReason) {
        const noteEl = document.createElement("div");
        noteEl.className = "month-row-meta-note is-rejected";
        noteEl.textContent = `เหตุผลที่ปฏิเสธ: ${record.rejectReason}`;
        body.appendChild(noteEl);
      }

      card.appendChild(body);

      const slipUrl = record ? record.slipUrl : null;
      const hasSlip = !!(slipUrl && slipUrl.startsWith("https://"));
      const canPay = !isTerminated && !ledger.paid && ledger.reviewStatus !== "pending" && ledger.remainingBalance > 0;

      if (hasSlip || canPay) {
        const footer = document.createElement("div");
        footer.className = "month-card-footer";

        if (hasSlip) {
          const viewBtn = document.createElement("button");
          viewBtn.type = "button";
          viewBtn.className = "month-card-btn";
          viewBtn.textContent = "🖼 ดูสลิป";
          viewBtn.addEventListener("click", () => {
            openSlipLightbox({
              title: `สลิป — ${m.label || m.id}`,
              subtitle: amountSubtext,
              slipUrl
            });
          });
          footer.appendChild(viewBtn);
        }

        if (canPay) {
          const payLink = document.createElement("a");
          payLink.href = `../student/index.html?month=${encodeURIComponent(m.id)}`;
          payLink.className = "month-card-btn is-primary";
          payLink.textContent = stateKey === "partial" ? "จ่ายส่วนที่เหลือ →" : "ชำระเดือนนี้ →";
          footer.appendChild(payLink);
        }

        card.appendChild(footer);
      }

      monthsList.appendChild(card);
    });
  }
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
