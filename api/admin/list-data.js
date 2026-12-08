const admin = require("firebase-admin");
const { checkIsAdmin } = require("../_lib/admins");
const { rateLimit, clientIp } = require("../_lib/rate-limit");

/* ------------------------------------------------------------
   Returns every user + payment doc for the admin dashboard, plus
   the full monthly-dues picture: every "months" definition (the
   billing periods an admin created via create-month.js) and every
   student's per-month payment record (payments/{nuid}/months/*).

   dashboard.js used to read the `users` and `payments` collections
   directly with the client SDK. That worked because firestore.rules
   used to allow `read: if true` on both. Now that payments/{nuid} is
   owner-only (request.auth.uid == nuid) and users is fully locked
   down, an admin's own auth session -- a Google uid -- will never
   match any nuid, so a direct client bulk read no longer returns
   anything. This endpoint does that bulk read server-side with the
   Admin SDK (which bypasses Firestore rules entirely) after
   independently verifying the caller is an approved admin, same
   pattern as every other api/admin/*.js file.

   monthlyPayments is fetched with ONE collectionGroup('months')
   query rather than 91 individual per-student subcollection reads
   -- the roster is small, but there's no reason to pay for 91 round
   trips when Firestore can flatten every payments/{nuid}/months/{monthId}
   doc into a single query.

   Requires the same env var as the other api/admin/*.js files (set
   in Vercel -> Project -> Settings -> Environment Variables):
   - FIREBASE_SERVICE_ACCOUNT_BASE64
------------------------------------------------------------ */

if (!admin.apps.length) {
  const saJson = Buffer.from(
    process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || "",
    "base64"
  ).toString("utf8");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(saJson))
  });
}

const USERS_CACHE_TTL_MS = 15 * 60_000;
let usersCache = { data: null, expiresAt: 0 };

module.exports = async function handler(request, response) {
  if (request.method !== "POST" && request.method !== "GET") {
    response.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    if (rateLimit(`list-data:${clientIp(request)}`, { limit: 60, windowMs: 60_000 }).limited) {
      response.status(429).json({ error: "Too many requests, please slow down" });
      return;
    }

    const authHeader = request.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!idToken) {
      response.status(401).json({ error: "Missing auth token" });
      return;
    }

    const decoded = await admin.auth().verifyIdToken(idToken);
    const email = (decoded.email || "").toLowerCase();
    const isGoogle = decoded.firebase && decoded.firebase.sign_in_provider === "google.com";
    const isVerified = !!decoded.email_verified || isGoogle;

    if (!isVerified || !(await checkIsAdmin(email))) {
      response.status(403).json({ error: "Not an approved admin", email });
      return;
    }

    const db = admin.firestore();

    const now = Date.now();
    const forceFreshUsers = request.body?.freshUsers === true;
    const needUsers = forceFreshUsers || !(usersCache.data && now < usersCache.expiresAt);
    const [usersSnap, paymentsSnap, monthsSnap, monthlySnap] = await Promise.all([
      needUsers ? db.collection("users").get() : Promise.resolve(null),
      db.collection("payments").get(),
      db.collection("months").get(),
      db.collectionGroup("months").get()
    ]);

    let users;
    if (usersSnap) {
      users = usersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      usersCache = { data: users, expiresAt: Date.now() + USERS_CACHE_TTL_MS };
    } else {
      users = usersCache.data;
    }

    const payments = paymentsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        studentStatus: data.studentStatus || null
      };
    });

    const months = monthsSnap.docs
      .map((d) => {
        const data = d.data() || {};
        return {
          id: d.id,
          ...data,
          createdAt: data.createdAt && typeof data.createdAt.toDate === "function" ? data.createdAt.toDate().toISOString() : (typeof data.createdAt === "string" ? data.createdAt : null),
          updatedAt: data.updatedAt && typeof data.updatedAt.toDate === "function" ? data.updatedAt.toDate().toISOString() : (typeof data.updatedAt === "string" ? data.updatedAt : null)
        };
      })
      .sort((a, b) => b.id.localeCompare(a.id));

    const monthlyPayments = {};
    monthlySnap.docs.forEach((d) => {
      if (!d.ref.parent.parent) return;
      const nuid = d.ref.parent.parent.id;
      const data = d.data();
      if (!monthlyPayments[nuid]) monthlyPayments[nuid] = {};
      monthlyPayments[nuid][d.id] = {
        paid: !!data.paid,
        reviewStatus: data.reviewStatus || null,
        slipUrl: data.slipUrl || null,
        slipPublicId: data.slipPublicId || null,
        slipHash: typeof data.slipHash === "string" && data.slipHash ? data.slipHash : null,
        amount: typeof data.amount === "number" ? data.amount : null,
        targetAmount: typeof data.targetAmount === "number" ? data.targetAmount : (typeof data.amount === "number" ? data.amount : null),
        paidAmount: typeof data.paidAmount === "number" ? data.paidAmount : (data.paid ? (data.targetAmount || data.amount || 0) : 0),
        remainingBalance: typeof data.remainingBalance === "number" ? data.remainingBalance : null,
        amountPaid: typeof data.amountPaid === "number" ? data.amountPaid : null,
        paymentMode: data.paymentMode || null,
        approvedAt: data.approvedAt && typeof data.approvedAt.toDate === "function" ? data.approvedAt.toDate().toISOString() : null,
        submittedAt: data.submittedAt && typeof data.submittedAt.toDate === "function" ? data.submittedAt.toDate().toISOString() : null,
        rejectedAt: data.rejectedAt && typeof data.rejectedAt.toDate === "function" ? data.rejectedAt.toDate().toISOString() : null,
        rejectReason: typeof data.rejectReason === "string" && data.rejectReason ? data.rejectReason : null,
        lateFee: typeof data.lateFee === "number" ? data.lateFee : null,
        daysLate: typeof data.daysLate === "number" ? data.daysLate : null,
        lateFeeAtSubmission: typeof data.lateFeeAtSubmission === "number" ? data.lateFeeAtSubmission : null,
        daysLateAtSubmission: typeof data.daysLateAtSubmission === "number" ? data.daysLateAtSubmission : null
      };
    });

    response.status(200).json({ users, payments, months, monthlyPayments });
  } catch (err) {
    console.error("Admin list-data failed:", err);
    response.status(500).json({ error: "Internal server error" });
  }
};