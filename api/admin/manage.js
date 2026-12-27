const admin = require("firebase-admin");
const { checkIsAdmin, clearAdminCache, OWNER_EMAIL, isOwnerEmail } = require("../_lib/admins");
const { rateLimit, clientIp } = require("../_lib/rate-limit");
const { isValidNuid } = require("../_lib/validate");
const { markStatsCacheStale } = require("../_lib/months");
const { writeAuditLog } = require("../_lib/audit");

/* ------------------------------------------------------------
   Consolidated Admin Management endpoint (/api/admin/manage)
   - GET  ?action=overview -> returns { users, admins, announcement, currentAdminEmail }
   - POST action=upsert-student
   - POST action=delete-student
   - POST action=add-admin
   - POST action=remove-admin
   - POST action=set-announcement
------------------------------------------------------------ */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

if (!admin.apps.length) {
  const saJson = Buffer.from(
    process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || "",
    "base64"
  ).toString("utf8");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(saJson))
  });
}

function sanitizeText(str, maxLen) {
  return String(str ?? "")
    .replace(/[<>"'&]/g, "")
    .trim()
    .slice(0, maxLen);
}

module.exports = async function handler(req, res) {
  try {
    if (rateLimit(`manage:${clientIp(req)}`, { limit: 60, windowMs: 60_000 }).limited) {
      res.status(429).json({ error: "Too many requests, please slow down" });
      return;
    }

    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!idToken) {
      res.status(401).json({ error: "Missing auth token" });
      return;
    }

    const decoded = await admin.auth().verifyIdToken(idToken);
    const email = (decoded.email || "").toLowerCase().trim();
    const isGoogle = decoded.firebase && decoded.firebase.sign_in_provider === "google.com";
    const isVerified = !!decoded.email_verified || isGoogle;

    if (!isVerified || !(await checkIsAdmin(email))) {
      res.status(403).json({ error: "Not an approved admin", email });
      return;
    }

    const db = admin.firestore();
    const action = String(req.query?.action || req.body?.action || "").toLowerCase();

    if (req.method === "GET") {
      if (action !== "overview") {
        res.status(400).json({ error: "Unknown GET action" });
        return;
      }

      const [usersSnap, adminsSnap, annSnap] = await Promise.all([
        db.collection("users").get(),
        db.collection("admins").get(),
        db.collection("settings").doc("announcement").get()
      ]);

      const users = usersSnap.docs
        .map((d) => ({
          id: d.id,
          name: d.data()?.name || "",
          email: d.data()?.email || "",
          stat: d.data()?.stat || "student"
        }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const admins = adminsSnap.docs
        .map((d) => {
          const data = d.data() || {};
          const admEmail = d.id.toLowerCase().trim();
          const isOwner = isOwnerEmail(admEmail);
          return {
            email: admEmail,
            enabled: isOwner ? true : data.enabled !== false,
            isOwner,
            addedBy: data.addedBy || null,
            addedAt: data.addedAt && typeof data.addedAt.toDate === "function" ? data.addedAt.toDate().toISOString() : null
          };
        });

      // Guarantee the protected root owner always appears at the top even if
      // their Firestore document was manually deleted.
      if (!admins.some((a) => a.isOwner)) {
        admins.push({
          email: OWNER_EMAIL,
          enabled: true,
          isOwner: true,
          addedBy: null,
          addedAt: null
        });
      }

      admins.sort((a, b) => {
        if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
        return a.email.localeCompare(b.email);
      });

      let announcement = null;
      if (annSnap.exists) {
        const d = annSnap.data() || {};
        announcement = {
          enabled: !!d.enabled,
          message: typeof d.message === "string" ? d.message : "",
          tone: ["info", "warn", "ok"].includes(d.tone) ? d.tone : "info",
          updatedBy: d.updatedBy || null,
          updatedAt: d.updatedAt && typeof d.updatedAt.toDate === "function" ? d.updatedAt.toDate().toISOString() : null
        };
      }

      res.status(200).json({ users, admins, announcement, currentAdminEmail: email, ownerEmail: OWNER_EMAIL });
      return;
    }

    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    if (action === "upsert-student") {
      const { nuid, name, email: studentEmail } = req.body || {};
      if (!isValidNuid(nuid)) {
        res.status(400).json({ error: "รหัสนิสิตต้องเป็นตัวเลข 8 หลัก" });
        return;
      }
      const cleanName = sanitizeText(name, 120);
      if (!cleanName) {
        res.status(400).json({ error: "กรุณากรอกชื่อ-สกุล" });
        return;
      }
      const cleanEmail = String(studentEmail ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 160) {
        res.status(400).json({ error: "รูปแบบอีเมลไม่ถูกต้อง" });
        return;
      }

      const userRef = db.collection("users").doc(nuid);
      const existingSnap = await userRef.get();
      const preservedStat = existingSnap.exists
        ? (existingSnap.data()?.stat || "ปกติ")
        : "ปกติ";

      const payload = {
        name: cleanName,
        email: cleanEmail,
        updatedBy: email,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };
      if (!existingSnap.exists || !existingSnap.data()?.stat) {
        payload.stat = preservedStat;
      }

      await userRef.set(payload, { merge: true });
      await markStatsCacheStale(db);
      await writeAuditLog(db, "upsert_student", email, { nuid, name: cleanName, email: cleanEmail });

      res.status(200).json({ ok: true, student: { id: nuid, name: cleanName, email: cleanEmail, stat: preservedStat } });
      return;
    }

    if (action === "delete-student") {
      const { nuid, confirm } = req.body || {};
      if (confirm !== true) {
        res.status(400).json({ error: "Missing confirm=true" });
        return;
      }
      if (!isValidNuid(nuid)) {
        res.status(400).json({ error: "รหัสนิสิตไม่ถูกต้อง" });
        return;
      }

      await db.collection("users").doc(nuid).delete();
      await markStatsCacheStale(db);
      await writeAuditLog(db, "delete_student", email, { nuid });

      res.status(200).json({ ok: true, nuid });
      return;
    }

    if (action === "add-admin") {
      const targetEmail = String(req.body?.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(targetEmail) || targetEmail.length > 160) {
        res.status(400).json({ error: "รูปแบบอีเมลไม่ถูกต้อง" });
        return;
      }

      if (isOwnerEmail(targetEmail)) {
        res.status(400).json({ error: "บัญชีนี้เป็นผู้ดูแลสูงสุด (Owner) ของระบบอยู่แล้ว" });
        return;
      }

      await db.collection("admins").doc(targetEmail).set(
        {
          enabled: true,
          addedBy: email,
          addedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        { merge: true }
      );
      clearAdminCache();
      await writeAuditLog(db, "add_admin", email, { targetEmail });

      res.status(200).json({ ok: true, email: targetEmail });
      return;
    }

    if (action === "remove-admin") {
      const { email: rawTarget, confirm } = req.body || {};
      if (confirm !== true) {
        res.status(400).json({ error: "Missing confirm=true" });
        return;
      }
      const targetEmail = String(rawTarget ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(targetEmail)) {
        res.status(400).json({ error: "รูปแบบอีเมลไม่ถูกต้อง" });
        return;
      }
      if (isOwnerEmail(targetEmail)) {
        res.status(403).json({ error: "ไม่สามารถถอดสิทธิ์ผู้ดูแลสูงสุด (Owner) ออกจากระบบได้" });
        return;
      }
      if (targetEmail === email) {
        res.status(400).json({ error: "ไม่สามารถลบสิทธิ์ของตัวเองได้" });
        return;
      }

      await db.collection("admins").doc(targetEmail).delete();
      clearAdminCache();
      await writeAuditLog(db, "remove_admin", email, { targetEmail });

      res.status(200).json({ ok: true, email: targetEmail });
      return;
    }

    if (action === "set-announcement") {
      const { enabled, message, tone } = req.body || {};
      const cleanMessage = sanitizeText(message, 300);
      const validTone = ["info", "warn", "ok"].includes(tone) ? tone : "info";
      const isEnabled = !!enabled && cleanMessage.length > 0;

      await db.collection("settings").doc("announcement").set(
        {
          enabled: isEnabled,
          message: cleanMessage,
          tone: validTone,
          updatedBy: email,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        { merge: true }
      );
      await writeAuditLog(db, "set_announcement", email, { enabled: isEnabled, tone: validTone, message: cleanMessage });

      res.status(200).json({ ok: true, announcement: { enabled: isEnabled, message: cleanMessage, tone: validTone, updatedBy: email, updatedAt: new Date().toISOString() } });
      return;
    }

    res.status(400).json({ error: "Unknown POST action" });
  } catch (err) {
    console.error("Admin manage failed:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};
