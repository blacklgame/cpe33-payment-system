/* ------------------------------------------------------------
   Admin System Management Page:
   - Pinned cohort announcement banner (/student & /stats)
   - Student roster add / edit / delete (uses native <dialog>)
   - Admin handover allowlist add / remove
------------------------------------------------------------ */
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";
import { auth } from "./firebase-admin.js";
import { touchActivity, checkIsInactive, clearActivity } from "../auth-session.js";
import { escapeHtml } from "../dues-ledger.js";

const ADMIN_LIST_CACHE_KEY = "cpe33_admin_list_cache";
const ANNOUNCEMENT_CACHE_KEY = "cpe33_announcement_cache";

const welcomeMsg = document.getElementById("welcomeMsg");
const logoutLink = document.getElementById("logoutLink");
const mainContent = document.getElementById("mainContent");
const loadingText = document.getElementById("loadingText");
const refreshManageBtn = document.getElementById("refreshManageBtn");
const adminToast = document.getElementById("adminToast");

const kpiRosterCount = document.getElementById("kpiRosterCount");
const kpiAdminsCount = document.getElementById("kpiAdminsCount");
const kpiAnnounceStatus = document.getElementById("kpiAnnounceStatus");
const kpiAnnounceSub = document.getElementById("kpiAnnounceSub");

const announcementSection = document.getElementById("announcementSection");
const announcementForm = document.getElementById("announcementForm");
const annEnabled = document.getElementById("annEnabled");
const annTone = document.getElementById("annTone");
const annMessage = document.getElementById("annMessage");
const annPreview = document.getElementById("annPreview");
const annUpdatedMeta = document.getElementById("annUpdatedMeta");
const saveAnnBtn = document.getElementById("saveAnnBtn");

const manageGrid = document.getElementById("manageGrid");
const addStudentBtn = document.getElementById("addStudentBtn");
const rosterSearchInput = document.getElementById("rosterSearchInput");
const rosterCountBadge = document.getElementById("rosterCountBadge");
const rosterTbody = document.getElementById("rosterTbody");
const rosterEmpty = document.getElementById("rosterEmpty");

const addAdminForm = document.getElementById("addAdminForm");
const newAdminEmail = document.getElementById("newAdminEmail");
const addAdminBtn = document.getElementById("addAdminBtn");
const adminsList = document.getElementById("adminsList");

// Native <dialog> refs
const studentFormDialog = document.getElementById("studentFormDialog");
const sfDialogTitle = document.getElementById("sfDialogTitle");
const sfCloseBtn = document.getElementById("sfCloseBtn");
const sfCancelBtn = document.getElementById("sfCancelBtn");
const studentForm = document.getElementById("studentForm");
const sfMode = document.getElementById("sfMode");
const sfNuid = document.getElementById("sfNuid");
const sfName = document.getElementById("sfName");
const sfEmail = document.getElementById("sfEmail");
const sfError = document.getElementById("sfError");
const sfSubmitBtn = document.getElementById("sfSubmitBtn");

const OWNER_EMAIL = "natthaphatb69@nu.ac.th";
let currentAdminUser = null;
let everLoaded = false;
let overviewState = {
  users: [],
  admins: [],
  announcement: null,
  currentAdminEmail: "",
  ownerEmail: OWNER_EMAIL
};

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

function invalidateSharedCaches() {
  try {
    sessionStorage.removeItem(ADMIN_LIST_CACHE_KEY);
    sessionStorage.removeItem(ANNOUNCEMENT_CACHE_KEY);
  } catch (_) {}
}

function goToLogin(query = "") {
  clearActivity();
  window.location.href = "./login.html" + query;
}

async function authorizedApi(method, url, body) {
  if (!currentAdminUser && auth.currentUser) {
    currentAdminUser = auth.currentUser;
  }
  if (!currentAdminUser) {
    goToLogin();
    throw new Error("Not signed in");
  }
  if (checkIsInactive()) {
    goToLogin();
    throw new Error("Session expired");
  }
  touchActivity();

  const sendReq = async (forceRefreshToken) => {
    const token = await currentAdminUser.getIdToken(forceRefreshToken);
    const headers = { Authorization: `Bearer ${token}` };
    const init = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    return fetch(url, init);
  };

  let res = await sendReq(false);
  if (res.status === 401 || res.status === 403) {
    res = await sendReq(true);
  }
  return res;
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
    if (!everLoaded) {
      everLoaded = true;
      await loadOverview();
    }
    return;
  }
  goToLogin();
}

onAuthStateChanged(auth, handleAuthState);

if (logoutLink) {
  logoutLink.addEventListener("click", async (e) => {
    e.preventDefault();
    invalidateSharedCaches();
    clearActivity();
    await signOut(auth);
    window.location.href = "./login.html";
  });
}

async function loadOverview() {
  loadingText.style.display = "";
  loadingText.textContent = "กำลังโหลดข้อมูลจัดการระบบ...";

  try {
    const res = await authorizedApi("GET", "/api/admin/manage?action=overview");
    if (res.status === 401 || res.status === 403) {
      let rejectedEmail = "";
      try {
        const errBody = await res.json();
        if (errBody?.email) rejectedEmail = errBody.email;
      } catch (_) {}
      const params = new URLSearchParams({ error: "forbidden" });
      if (rejectedEmail) params.set("email", rejectedEmail);
      goToLogin("?" + params.toString());
      return;
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to load overview");
    }

    overviewState = {
      users: Array.isArray(data.users) ? data.users : [],
      admins: Array.isArray(data.admins) ? data.admins : [],
      announcement: data.announcement || null,
      currentAdminEmail: String(data.currentAdminEmail || currentAdminUser?.email || "").toLowerCase(),
      ownerEmail: String(data.ownerEmail || OWNER_EMAIL).toLowerCase()
    };

    loadingText.style.display = "none";
    announcementSection.style.display = "";
    manageGrid.style.display = "";

    syncAnnouncementUi();
    renderKpis();
    renderRoster();
    renderAdmins();
  } catch (err) {
    console.error("loadOverview failed:", err);
    loadingText.style.display = "";
    loadingText.textContent = "โหลดข้อมูลไม่สำเร็จ กรุณากดรีเฟรชใหม่อีกครั้ง";
  }
}

function renderKpis() {
  if (kpiRosterCount) kpiRosterCount.textContent = String(overviewState.users.length);
  const enabledAdmins = overviewState.admins.filter((a) => a.enabled !== false).length;
  if (kpiAdminsCount) kpiAdminsCount.textContent = String(enabledAdmins);

  const ann = overviewState.announcement;
  const isActive = !!(ann && ann.enabled && ann.message);
  if (kpiAnnounceStatus) kpiAnnounceStatus.textContent = isActive ? "กำลังแสดงผล" : "ปิดอยู่";
  if (kpiAnnounceSub) {
    kpiAnnounceSub.textContent = isActive
      ? ann.message.slice(0, 60) + (ann.message.length > 60 ? "..." : "")
      : "แสดงบนหน้าส่งสลิปและเช็กสถานะนิสิต";
  }
}

function updateAnnouncementPreview() {
  const tone = ["info", "warn", "ok"].includes(annTone.value) ? annTone.value : "info";
  const text = annMessage.value.trim();
  annPreview.className = `cohort-announcement tone-${tone}`;
  if (!text) {
    annPreview.textContent = "ยังไม่มีข้อความประกาศ";
    annPreview.style.opacity = "0.55";
  } else {
    annPreview.textContent = annEnabled.checked ? text : `[ปิดอยู่] ${text}`;
    annPreview.style.opacity = annEnabled.checked ? "1" : "0.6";
  }
}

function syncAnnouncementUi() {
  const ann = overviewState.announcement || {};
  annEnabled.checked = !!ann.enabled;
  annTone.value = ["info", "warn", "ok"].includes(ann.tone) ? ann.tone : "info";
  annMessage.value = ann.message || "";
  if (ann.updatedAt) {
    const dt = new Date(ann.updatedAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" });
    annUpdatedMeta.textContent = `อัปเดตล่าสุด: ${dt}${ann.updatedBy ? ` โดย ${ann.updatedBy}` : ""}`;
  } else {
    annUpdatedMeta.textContent = "ยังไม่เคยตั้งค่าประกาศ";
  }
  updateAnnouncementPreview();
}

[annEnabled, annTone, annMessage].forEach((el) => {
  el?.addEventListener("input", updateAnnouncementPreview);
  el?.addEventListener("change", updateAnnouncementPreview);
});

announcementForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  saveAnnBtn.disabled = true;
  const origText = saveAnnBtn.textContent;
  saveAnnBtn.textContent = "กำลังบันทึก...";

  try {
    const res = await authorizedApi("POST", "/api/admin/manage", {
      action: "set-announcement",
      enabled: annEnabled.checked,
      tone: annTone.value,
      message: annMessage.value.trim()
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "บันทึกประกาศไม่สำเร็จ");
    }
    overviewState.announcement = data.announcement;
    invalidateSharedCaches();
    syncAnnouncementUi();
    renderKpis();
    showToast("บันทึกป้ายประกาศเรียบร้อยแล้ว");
  } catch (err) {
    alert(err.message || "เกิดข้อผิดพลาด");
  } finally {
    saveAnnBtn.disabled = false;
    saveAnnBtn.textContent = origText;
  }
});

function renderRoster() {
  const q = (rosterSearchInput?.value || "").trim().toLowerCase();
  const list = overviewState.users.filter((u) => {
    if (!q) return true;
    return `${u.id} ${u.name} ${u.email}`.toLowerCase().includes(q);
  });

  if (rosterCountBadge) {
    rosterCountBadge.textContent = q
      ? `${list.length} / ${overviewState.users.length} คน`
      : `${overviewState.users.length} คน`;
  }

  rosterTbody.innerHTML = "";
  if (list.length === 0) {
    rosterEmpty.style.display = "";
    return;
  }
  rosterEmpty.style.display = "none";

  const frag = document.createDocumentFragment();
  list.forEach((u) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(u.id)}</strong></td>
      <td>${escapeHtml(u.name || "-")}</td>
      <td>${escapeHtml(u.email || "-")}</td>
      <td class="col-actions-td">
        <button type="button" class="btn-row-edit">แก้ไข</button>
        <button type="button" class="btn-row-del">ลบ</button>
      </td>
    `;
    tr.querySelector(".btn-row-edit").addEventListener("click", () => {
      openStudentDialog("edit", u);
    });
    tr.querySelector(".btn-row-del").addEventListener("click", () => {
      handleDeleteStudent(u);
    });
    frag.appendChild(tr);
  });
  rosterTbody.appendChild(frag);
}

rosterSearchInput?.addEventListener("input", renderRoster);

async function handleDeleteStudent(u) {
  if (!confirm(`ยืนยันการลบนิสิต "${u.id} - ${u.name}" ออกจากรายชื่อ?\n(ประวัติสลิปเดิมในฐานข้อมูลจะไม่ถูกลบ แต่นิสิตจะไม่สามารถเข้าสู่ระบบด้วยบัญชีนี้ได้อีก)`)) {
    return;
  }
  try {
    const res = await authorizedApi("POST", "/api/admin/manage", {
      action: "delete-student",
      nuid: u.id,
      confirm: true
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "ลบนิสิตไม่สำเร็จ");
    }
    overviewState.users = overviewState.users.filter((item) => item.id !== u.id);
    invalidateSharedCaches();
    renderKpis();
    renderRoster();
    showToast(`ลบนิสิต ${u.id} แล้ว`);
  } catch (err) {
    alert(err.message || "เกิดข้อผิดพลาดในการลบนิสิต");
  }
}

// Native <dialog> light-dismiss fallback & clean state reset
if (studentFormDialog) {
  studentFormDialog.addEventListener("close", () => {
    studentFormDialog.returnValue = "";
  });

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    studentFormDialog.addEventListener("click", (e) => {
      const rect = studentFormDialog.getBoundingClientRect();
      const clickedInside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!clickedInside) {
        studentFormDialog.close("dismiss");
      }
    });
  }
}

function openStudentDialog(mode, student = null) {
  if (!studentFormDialog) return;
  sfMode.value = mode;
  sfError.style.display = "none";
  sfError.textContent = "";

  if (mode === "edit" && student) {
    sfDialogTitle.textContent = `แก้ไขข้อมูลนิสิต (${student.id})`;
    sfNuid.value = student.id;
    sfNuid.readOnly = true;
    sfName.value = student.name || "";
    sfEmail.value = student.email || "";
  } else {
    sfDialogTitle.textContent = "เพิ่มนิสิตใหม่";
    sfNuid.value = "";
    sfNuid.readOnly = false;
    sfName.value = "";
    sfEmail.value = "";
  }

  studentFormDialog.returnValue = "";
  studentFormDialog.showModal();
  if (mode === "edit") {
    sfName.focus();
  } else {
    sfNuid.focus();
  }
}

addStudentBtn?.addEventListener("click", () => openStudentDialog("create"));
sfCloseBtn?.addEventListener("click", () => studentFormDialog?.close("cancel"));
sfCancelBtn?.addEventListener("click", () => studentFormDialog?.close("cancel"));

studentForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  sfError.style.display = "none";
  sfSubmitBtn.disabled = true;
  const orig = sfSubmitBtn.textContent;
  sfSubmitBtn.textContent = "กำลังบันทึก...";

  try {
    const res = await authorizedApi("POST", "/api/admin/manage", {
      action: "upsert-student",
      nuid: sfNuid.value.trim(),
      name: sfName.value.trim(),
      email: sfEmail.value.trim().toLowerCase()
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "บันทึกข้อมูลไม่สำเร็จ");
    }

    const saved = data.student;
    const idx = overviewState.users.findIndex((u) => u.id === saved.id);
    if (idx >= 0) {
      overviewState.users[idx] = { ...overviewState.users[idx], ...saved };
    } else {
      overviewState.users.push({ ...saved });
      overviewState.users.sort((a, b) => a.id.localeCompare(b.id));
    }

    invalidateSharedCaches();
    renderKpis();
    renderRoster();
    studentFormDialog.close("saved");
    showToast(`บันทึกนิสิต ${saved.id} เรียบร้อย`);
  } catch (err) {
    sfError.textContent = err.message || "เกิดข้อผิดพลาด";
    sfError.style.display = "block";
  } finally {
    sfSubmitBtn.disabled = false;
    sfSubmitBtn.textContent = orig;
  }
});

function renderAdmins() {
  adminsList.innerHTML = "";
  if (overviewState.admins.length === 0) {
    adminsList.innerHTML = `<div class="empty-inline">ยังไม่มีรายชื่อ Admin</div>`;
    return;
  }

  const ownerEmail = overviewState.ownerEmail || OWNER_EMAIL;
  const sortedAdmins = overviewState.admins.slice().sort((a, b) => {
    const aOwner = !!(a.isOwner || a.email === ownerEmail);
    const bOwner = !!(b.isOwner || b.email === ownerEmail);
    if (aOwner !== bOwner) return aOwner ? -1 : 1;
    return a.email.localeCompare(b.email);
  });

  sortedAdmins.forEach((adm) => {
    const isOwner = !!(adm.isOwner || adm.email === ownerEmail);
    const isSelf = adm.email === overviewState.currentAdminEmail;
    const item = document.createElement("div");
    item.className = isOwner ? "admin-item admin-item-owner" : "admin-item";

    const addedDate = adm.addedAt
      ? new Date(adm.addedAt).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok" })
      : "ค่าเริ่มต้นระบบ";

    const metaText = isOwner
      ? "ปกป้องถาวร · ไม่สามารถถอดสิทธิ์ได้"
      : `เพิ่มเมื่อ ${escapeHtml(addedDate)}${adm.addedBy ? ` · โดย ${escapeHtml(adm.addedBy)}` : ""}`;

    item.innerHTML = `
      <div class="admin-item-info">
        <div class="admin-item-email">
          ${escapeHtml(adm.email)}
          ${isOwner ? `<span class="owner-badge">👑 ผู้ดูแลสูงสุด</span>` : ""}
          ${isSelf ? `<span class="self-badge">บัญชีของคุณ</span>` : ""}
        </div>
        <div class="admin-item-meta">${metaText}</div>
      </div>
    `;

    if (!isOwner && !isSelf) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-row-del";
      delBtn.textContent = "ถอดสิทธิ์";
      delBtn.addEventListener("click", () => handleRemoveAdmin(adm.email));
      item.appendChild(delBtn);
    }

    adminsList.appendChild(item);
  });
}

async function handleRemoveAdmin(email) {
  if (email === (overviewState.ownerEmail || OWNER_EMAIL)) {
    alert("ไม่สามารถถอดสิทธิ์ผู้ดูแลสูงสุด (Owner) ออกจากระบบได้");
    return;
  }
  if (!confirm(`ยืนยันการถอดสิทธิ์ผู้ดูแลระบบของ "${email}" ?`)) return;
  try {
    const res = await authorizedApi("POST", "/api/admin/manage", {
      action: "remove-admin",
      email,
      confirm: true
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "ถอดสิทธิ์ไม่สำเร็จ");
    }
    overviewState.admins = overviewState.admins.filter((a) => a.email !== email);
    renderKpis();
    renderAdmins();
    showToast(`ถอดสิทธิ์ ${email} แล้ว`);
  } catch (err) {
    alert(err.message || "เกิดข้อผิดพลาด");
  }
}

addAdminForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = (newAdminEmail.value || "").trim().toLowerCase();
  if (!email) return;

  addAdminBtn.disabled = true;
  const orig = addAdminBtn.textContent;
  addAdminBtn.textContent = "กำลังเพิ่ม...";

  try {
    const res = await authorizedApi("POST", "/api/admin/manage", {
      action: "add-admin",
      email
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "เพิ่มผู้ดูแลไม่สำเร็จ");
    }

    const exists = overviewState.admins.some((a) => a.email === email);
    if (!exists) {
      overviewState.admins.push({
        email,
        enabled: true,
        addedBy: overviewState.currentAdminEmail,
        addedAt: new Date().toISOString()
      });
      overviewState.admins.sort((a, b) => a.email.localeCompare(b.email));
    }

    newAdminEmail.value = "";
    renderKpis();
    renderAdmins();
    showToast(`เพิ่มผู้ดูแล ${email} เรียบร้อย`);
  } catch (err) {
    alert(err.message || "เกิดข้อผิดพลาด");
  } finally {
    addAdminBtn.disabled = false;
    addAdminBtn.textContent = orig;
  }
});

refreshManageBtn?.addEventListener("click", async () => {
  refreshManageBtn.disabled = true;
  const orig = refreshManageBtn.textContent;
  refreshManageBtn.textContent = "⏳ กำลังโหลด...";
  try {
    await loadOverview();
    showToast("อัปเดตข้อมูลล่าสุดแล้ว");
  } finally {
    refreshManageBtn.disabled = false;
    refreshManageBtn.textContent = orig;
  }
});
