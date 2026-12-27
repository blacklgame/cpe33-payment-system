/* ------------------------------------------------------------
   Loads the admin email whitelist and checks if a given email
   is an authorized admin.

   Preferred source: Firestore "admins" collection, where the document
   ID is the lowercased email address. If the document exists and
   does not have enabled: false, the user is authorized. This allows
   adding/removing admins instantly without changing environment
   variables or redeploying code.

   Fallback: ADMIN_EMAILS env var (comma-separated, e.g. "a@nu.ac.th,b@nu.ac.th"),
   set in Vercel -> Project -> Settings -> Environment Variables.
------------------------------------------------------------ */
const admin = require("firebase-admin");

// Ensure firebase-admin is initialized if credentials are available
if (!admin.apps.length) {
  try {
    const saJson = Buffer.from(
      process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || "",
      "base64"
    ).toString("utf8");

    if (saJson) {
      admin.initializeApp({
        credential: admin.credential.cert(JSON.parse(saJson))
      });
    }
  } catch (err) {
    console.warn("Could not initialize firebase-admin in admins.js:", err.message);
  }
}

// Protected root owner email — always holds highest-priority admin access
// and cannot be revoked through the admin UI, API, or Firestore deletion.
const OWNER_EMAIL = "natthaphatb69@nu.ac.th";

function isOwnerEmail(email) {
  return typeof email === "string" && email.toLowerCase().trim() === OWNER_EMAIL;
}

const ADMIN_CACHE_TTL_MS = 15 * 60_000;
const adminCache = new Map();

function clearAdminCache() {
  adminCache.clear();
}

function getCachedAdmin(email) {
  const entry = adminCache.get(email);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    adminCache.delete(email);
    return undefined;
  }
  return entry.isAdmin;
}

function setCachedAdmin(email, isAdmin) {
  if (adminCache.size > 500) adminCache.clear();
  adminCache.set(email, { isAdmin, expiresAt: Date.now() + ADMIN_CACHE_TTL_MS });
  return isAdmin;
}

async function checkIsAdmin(email) {
  if (!email || typeof email !== "string") return false;
  const lowerEmail = email.toLowerCase().trim();

  // Root owner always bypasses cache/Firestore so they can never be locked out
  if (isOwnerEmail(lowerEmail)) return true;

  const cached = getCachedAdmin(lowerEmail);
  if (cached !== undefined) return cached;

  // 1. Try checking Firestore database
  if (admin.apps.length) {
    try {
      const db = admin.firestore();
      // First try direct lookup using lowercased email as document ID
      const adminDoc = await db.collection("admins").doc(lowerEmail).get();
      if (adminDoc.exists) {
        const data = adminDoc.data();
        if (data && data.enabled === false) {
          return setCachedAdmin(lowerEmail, false);
        }
        return setCachedAdmin(lowerEmail, true);
      }

      // Fallback: list all admins and check case-insensitively (handles manual creation casing / field mistakes)
      const adminsSnap = await db.collection("admins").get();
      for (const doc of adminsSnap.docs) {
        const docIdLower = doc.id.toLowerCase().trim();
        const data = doc.data();
        const emailField = data && typeof data.email === "string" ? data.email.toLowerCase().trim() : null;

        if (docIdLower === lowerEmail || emailField === lowerEmail) {
          if (data && data.enabled === false) {
            return setCachedAdmin(lowerEmail, false);
          }
          return setCachedAdmin(lowerEmail, true);
        }
      }
      return setCachedAdmin(lowerEmail, false);
    } catch (err) {
      console.warn("Failed to check admin status in Firestore, falling back:", err.message);
    }
  }

  // 2. Fallback to ADMIN_EMAILS env var
  const fromEnv = process.env.ADMIN_EMAILS;
  if (fromEnv && fromEnv.trim().length > 0) {
    const envEmails = fromEnv
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    return envEmails.includes(lowerEmail);
  }

  return false;
}

module.exports = { checkIsAdmin, clearAdminCache, OWNER_EMAIL, isOwnerEmail };
