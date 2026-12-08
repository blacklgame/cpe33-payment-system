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
    label: "ปกติ",
    pillClass: "status-normal",
    cardClass: "card-normal",
    note: "ชำระเงินครบทุกเดือนที่เปิดไว้แล้ว"
  },
  termination: {
    label: "พ้นสภาพ",
    pillClass: "status-termination",
    cardClass: "card-termination",
    note: "สถานะนิสิตของคุณถูกตั้งเป็น \"พ้นสภาพ\" หากคิดว่าไม่ถูกต้อง กรุณาติดต่อผู้ดูแลระบบ"
  },
  partial: {
    label: "ผ่อนจ่าย",
    pillClass: "status-partial",
    cardClass: "card-partial",
    note: "คุณมียอดผ่อนชำระค้างอยู่ กรุณาอัปโหลดสลิปชำระส่วนที่เหลือที่หน้าหลัก"
  },
  unpaid: {
    label: "ยังไม่จ่าย",
    pillClass: "status-unpaid",
    cardClass: "card-unpaid",
    note: "มีเดือนที่ยังไม่ได้ชำระเงิน กรุณาอัปโหลดสลิปที่หน้าหลัก"
  },
  pending: {
    label: "รอตรวจสอบ",
    pillClass: "status-pending",
    cardClass: "card-pending",
    note: "ได้รับสลิปของคุณแล้ว กำลังรอผู้ดูแลระบบตรวจสอบ"
  }
};

const MONTH_PILL_META = {
  paid: { label: "จ่ายแล้ว", pillClass: "status-normal" },
  pending: { label: "รอตรวจสอบ", pillClass: "status-pending" },
  partial: { label: "ผ่อนจ่าย", pillClass: "status-partial" },
  unpaid: { label: "ยังไม่จ่าย", pillClass: "status-unpaid" },
  rejected: { label: "ถูกปฏิเสธ", pillClass: "status-rejected" }
};

const raw = sessionStorage.getItem("cpe33_user");

if (!raw) {
  window.location.href = "../index.html";
} else {
  const user = JSON.parse(raw);

  document.getElementById("greeting").textContent = `สวัสดี, ${user.name}`;
  document.getElementById("userName").textContent = user.name;
  document.getElementById("userEmail").textContent = user.email;
  document.getElementById("detailNuid").textContent = user.id;

  const avatarEl = document.querySelector(".avatar-placeholder");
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
  const detailPaid = document.getElementById("detailPaid");
  const detailRemaining = document.getElementById("detailRemaining");
  const detailStudentStatus = document.getElementById("detailStudentStatus");
  const rejectedAlertBanner = document.getElementById("rejectedAlertBanner");
  const cohortAnnouncementBanner = document.getElementById("cohortAnnouncementBanner");
  const monthsHint = document.getElementById("monthsHint");
  const monthsList = document.getElementById("monthsList");

  const ANNOUNCEMENT_CACHE_KEY = "cpe33_announcement_cache";
  const ANNOUNCEMENT_CACHE_TTL_MS = 5 * 60_000;
  const MONTHS_CACHE_KEY = "cpe33_months_cache";
  const MONTHS_CACHE_TTL_MS = 5 * 60_000;
  const BATCH_PROGRESS_CACHE_KEY = "cpe33_batch_progress_cache";
  const BATCH_PROGRESS_CACHE_TTL_MS = 2 * 60_000;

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
      return;
    }
    try {
      const currentUser = auth.currentUser;
      if (!currentUser) return;
      const token = await currentUser.getIdToken();
      const res = await fetch("/api/events/list?action=announcement", {
        headers: { Authorization: `Bearer ${token}` }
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
    if (ledgers.some((l) => l.reviewStatus === "pending")) return "pending";
    if (ledgers.some((l) => l.paidAmount > 0)) return "partial";
    return "unpaid";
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

        const overall = override || computeOverallStatus(months, statusByMonth);
        const meta = STATUS_META[overall] || STATUS_META.unpaid;

        statusBadge.textContent = meta.label;
        statusBadge.className = `status-pill ${meta.pillClass}`;
        statusCard.className = `status-card ${meta.cardClass}`;
        statusNote.textContent = meta.note;

        const paidCount = months.filter((m) => getLedgerInfo(m, statusByMonth[m.id]).paid).length;
        detailPaid.textContent = months.length ? `${paidCount}/${months.length} เดือน` : "-";
        detailStudentStatus.textContent = meta.label;

        if (detailRemaining) {
          if (override === "termination") {
            detailRemaining.textContent = "-";
            detailRemaining.className = "detail-value";
          } else {
            let totalRemaining = 0;
            let totalLateFee = 0;
            months.forEach((m) => {
              const l = getLedgerInfo(m, statusByMonth[m.id]);
              totalRemaining += l.remainingBalance;
              if (!l.paid) totalLateFee += l.lateFee;
            });
            detailRemaining.textContent = totalLateFee > 0
              ? `฿${totalRemaining.toLocaleString("th-TH")} (+ปรับ ${totalLateFee}฿)`
              : `฿${totalRemaining.toLocaleString("th-TH")}`;
            detailRemaining.className = `detail-value ${totalRemaining > 0 ? "is-due" : "is-clear"}`;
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
              <div class="rejected-alert-title">⚠️ สลิปถูกปฏิเสธ (${rejectedList.length} เดือน) — กรุณาอัปโหลดใหม่ที่หน้าหลัก</div>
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
        if (topSlipUrl && topSlipUrl.startsWith("https://")) {
          slipLink.href = topSlipUrl;
          slipLink.classList.add("show");
        }

        renderBatchProgress(months, liveBatchMonths);
        renderMonthsList(months, statusByMonth);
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

    batchProgressTitle.textContent = `📊 ความคืบหน้าของรุ่น`;
    batchProgressPct.textContent = `${paidPct}%`;
    if (batchProgressBar) batchProgressBar.setAttribute("aria-valuenow", String(paidPct));

    batchProgressSub.textContent = `${monthLabel} · จ่ายแล้ว ${paid} / ${total} คน · ยังไม่จ่าย ${Math.max(0, total - paid)} คน`;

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

  function renderMonthsList(months, statusByMonth) {
    monthsList.innerHTML = "";

    if (months.length === 0) {
      monthsHint.textContent = "ยังไม่มีเดือนที่เปิดให้ชำระเงิน";
      const oldTabs = document.getElementById("statsYearTabs");
      if (oldTabs) oldTabs.remove();
      return;
    }

    monthsHint.textContent = "";

    const years = Array.from(new Set(months.map((m) => String(m.year || m.id.split("-")[0])))).sort().reverse();

    if (!selectedStatsYear || (!years.includes(selectedStatsYear) && selectedStatsYear !== "all")) {
      selectedStatsYear = years[0] || "all";
    }

    let tabsBar = document.getElementById("statsYearTabs");
    if (!tabsBar) {
      tabsBar = document.createElement("div");
      tabsBar.id = "statsYearTabs";
      tabsBar.className = "year-tabs-container";
      monthsList.parentNode.insertBefore(tabsBar, monthsList);
    }
    tabsBar.innerHTML = "";

    if (years.length > 1) {
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = `year-tab-btn ${selectedStatsYear === "all" ? "active" : ""}`;
      allBtn.textContent = "ทั้งหมด";
      allBtn.addEventListener("click", () => {
        selectedStatsYear = "all";
        renderMonthsList(months, statusByMonth);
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
        renderMonthsList(months, statusByMonth);
      });
      tabsBar.appendChild(yrBtn);
    });

    const filteredMonths = months.filter((m) => {
      if (selectedStatsYear === "all") return true;
      const mYr = String(m.year || m.id.split("-")[0]);
      return mYr === selectedStatsYear;
    });

    filteredMonths.forEach((m) => {
      const record = statusByMonth[m.id];
      const ledger = getLedgerInfo(m, record);

      let pillLabel = MONTH_PILL_META.unpaid.label;
      let pillClass = MONTH_PILL_META.unpaid.pillClass;
      let amountSubtext = `${ledger.totalDue.toLocaleString("th-TH")} บาท`;

      if (ledger.paid) {
        pillLabel = MONTH_PILL_META.paid.label;
        pillClass = MONTH_PILL_META.paid.pillClass;
        amountSubtext = `ชำระแล้ว ${ledger.totalDue.toLocaleString("th-TH")} บาท`;
      } else if (ledger.reviewStatus === "pending") {
        pillLabel = MONTH_PILL_META.pending.label;
        pillClass = MONTH_PILL_META.pending.pillClass;
        amountSubtext = `รอตรวจสอบสลิป (${ledger.totalDue.toLocaleString("th-TH")} บาท)`;
      } else if (ledger.paidAmount > 0) {
        pillLabel = `ผ่อนจ่าย (${ledger.paidAmount.toLocaleString("th-TH")}/${ledger.totalDue.toLocaleString("th-TH")} บาท)`;
        pillClass = MONTH_PILL_META.partial.pillClass;
        amountSubtext = `ชำระแล้ว ${ledger.paidAmount.toLocaleString("th-TH")}/${ledger.totalDue.toLocaleString("th-TH")} บาท (คงเหลือ ${ledger.remainingBalance.toLocaleString("th-TH")} บาท)`;
      } else if (ledger.reviewStatus === "rejected") {
        pillLabel = MONTH_PILL_META.rejected.label;
        pillClass = MONTH_PILL_META.rejected.pillClass;
      }

      const row = document.createElement("div");
      row.className = "month-row";

      const dueLabel = ledger.dueDate && !ledger.paid ? ` · ครบกำหนด ${escapeHtml(formatThaiDate(ledger.dueDate))}` : "";
      const lateBadge = ledger.lateFee > 0
        ? `<span class="late-fee-badge">+ค่าปรับ ${ledger.lateFee.toLocaleString("th-TH")}฿${ledger.daysLate ? ` (${ledger.daysLate} วัน)` : ""}</span>`
        : "";

      let extraNoteHtml = "";
      if (ledger.paid && record?.approvedAt) {
        extraNoteHtml = `<div class="month-row-meta-note is-approved">อนุมัติเมื่อ ${escapeHtml(formatThaiDate(record.approvedAt))}</div>`;
      } else if (!ledger.paid && ledger.reviewStatus === "rejected" && record?.rejectReason) {
        extraNoteHtml = `<div class="month-row-meta-note is-rejected">เหตุผลที่ปฏิเสธ: ${escapeHtml(record.rejectReason)}</div>`;
      }

      const left = document.createElement("div");
      left.className = "month-row-left";
      left.innerHTML = `<div class="month-row-label">${escapeHtml(m.label || m.id)}${lateBadge}</div>` +
        `<div class="month-row-amount">${amountSubtext}${dueLabel}</div>` +
        extraNoteHtml;
      row.appendChild(left);

      const right = document.createElement("div");
      right.className = "month-row-right";

      const slipUrl = record ? record.slipUrl : null;
      if (slipUrl && slipUrl.startsWith("https://")) {
        const link = document.createElement("a");
        link.href = slipUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.className = "month-row-slip-link";
        link.textContent = "ดูสลิป";
        right.appendChild(link);
      }

      const pill = document.createElement("span");
      pill.className = `status-pill ${pillClass}`;
      pill.textContent = pillLabel;
      right.appendChild(pill);

      row.appendChild(right);
      monthsList.appendChild(row);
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
