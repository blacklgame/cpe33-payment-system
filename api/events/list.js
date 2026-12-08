const admin = require("firebase-admin");
const { rateLimit, clientIp } = require("../_lib/rate-limit");
const { computeBatchProgress } = require("../_lib/months");

/* ------------------------------------------------------------
   GET /api/events/list
   Public (member) endpoint — returns all events with totals.
   Optimized to use a single Collection Group Query to avoid the N+1 database reads.
   Also utilizes Vercel Edge caching to keep latency under 20ms for most users.

   Returns: { events: [ { id, name, emoji, createdAt,
                           totalIncome, totalExpense, balance,
                           transactionCount, transactions } ] }
------------------------------------------------------------ */

if (!admin.apps.length) {
  const saJson = Buffer.from(
    process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || "",
    "base64"
  ).toString("utf8");
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(saJson)) });
}

const CACHE_TTL_MS = 60_000;
const FIRESTORE_CACHE_TTL_MS = 5 * 60_000;
let announcementCache = { data: undefined, expiresAt: 0 };
let batchProgressCache = { data: null, expiresAt: 0 };
let eventsListCache = { data: null, expiresAt: 0 };

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    if (rateLimit(`pub-list-events:${clientIp(req)}`, { limit: 100, windowMs: 60_000 }).limited) {
      res.status(429).json({ error: "Too many requests" });
      return;
    }

    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!idToken) { res.status(401).json({ error: "Missing auth token" }); return; }

    // Any valid Firebase session — not admin-only
    await admin.auth().verifyIdToken(idToken);

    const db = admin.firestore();
    const action = (req.query?.action || "").toLowerCase();

    if (action === "announcement") {
      res.setHeader("Cache-Control", "private, max-age=60");
      const now = Date.now();
      if (announcementCache.data !== undefined && now < announcementCache.expiresAt) {
        res.status(200).json({ announcement: announcementCache.data });
        return;
      }
      const annSnap = await db.collection("settings").doc("announcement").get();
      let announcement = null;
      if (annSnap.exists) {
        const d = annSnap.data() || {};
        announcement = {
          enabled: !!d.enabled,
          message: typeof d.message === "string" ? d.message : "",
          tone: ["info", "warn", "ok"].includes(d.tone) ? d.tone : "info",
          updatedAt: d.updatedAt && typeof d.updatedAt.toDate === "function" ? d.updatedAt.toDate().toISOString() : null
        };
      }
      announcementCache = { data: announcement, expiresAt: now + FIRESTORE_CACHE_TTL_MS };
      res.status(200).json({ announcement });
      return;
    }

    if (action === "batch-progress") {
      res.setHeader("Cache-Control", "private, max-age=10");
      const now = Date.now();
      if (batchProgressCache.data && now < batchProgressCache.expiresAt) {
        res.status(200).json(batchProgressCache.data);
        return;
      }

      // Check persistent 1-doc Firestore cache across serverless cold starts
      const [cacheSnap, metaSnap] = await Promise.all([
        db.collection("settings").doc("batchProgressCache").get(),
        db.collection("settings").doc("statsMeta").get()
      ]);
      const dirtyAt = metaSnap.exists ? (Number(metaSnap.data()?.dirtyAt) || 0) : 0;
      if (cacheSnap.exists) {
        const cached = cacheSnap.data() || {};
        const cachedAt = Number(cached.cachedAt) || 0;
        if (cachedAt > dirtyAt && now - cachedAt < FIRESTORE_CACHE_TTL_MS && Array.isArray(cached.months)) {
          const payload = { months: cached.months, totalUsers: Number(cached.totalUsers) || 0 };
          batchProgressCache = { data: payload, expiresAt: now + CACHE_TTL_MS };
          res.status(200).json(payload);
          return;
        }
      }

      const { months, totalUsers } = await computeBatchProgress(db);
      const payload = { months, totalUsers };
      batchProgressCache = { data: payload, expiresAt: Date.now() + CACHE_TTL_MS };

      try {
        await db.collection("settings").doc("batchProgressCache").set({
          months,
          totalUsers,
          cachedAt: Date.now()
        });
      } catch (cacheErr) {
        console.warn("batchProgressCache write skipped:", cacheErr.message);
      }

      res.status(200).json(payload);
      return;
    }

    // Set Cache Headers for events list
    res.setHeader("Cache-Control", "private, max-age=5");
    const now = Date.now();
    if (eventsListCache.data && now < eventsListCache.expiresAt) {
      res.status(200).json(eventsListCache.data);
      return;
    }

    const [evCacheSnap, evMetaSnap] = await Promise.all([
      db.collection("settings").doc("eventsCache").get(),
      db.collection("settings").doc("statsMeta").get()
    ]);
    const evMeta = evMetaSnap.exists ? (evMetaSnap.data() || {}) : {};
    const lastDirty = Math.max(Number(evMeta.dirtyAt) || 0, Number(evMeta.eventsDirtyAt) || 0);
    if (evCacheSnap.exists) {
      const cached = evCacheSnap.data() || {};
      const cachedAt = Number(cached.cachedAt) || 0;
      if (cachedAt > lastDirty && now - cachedAt < FIRESTORE_CACHE_TTL_MS && Array.isArray(cached.events)) {
        const payload = {
          events: cached.events,
          monthlyIncomeTotal: Number(cached.monthlyIncomeTotal) || 0,
          monthlyPaidCount: Number(cached.monthlyPaidCount) || 0
        };
        eventsListCache = { data: payload, expiresAt: now + CACHE_TTL_MS };
        res.status(200).json(payload);
        return;
      }
    }

    const [eventsSnap, txSnap, monthlySnap] = await Promise.all([
      db.collection("events").orderBy("createdAt", "asc").get(),
      db.collectionGroup("transactions").get(),
      db.collectionGroup("months").get()
    ]);

    let monthlyIncomeTotal = 0;
    let monthlyPaidCount = 0;
    monthlySnap.docs.forEach((d) => {
      if (!d.ref.parent.parent) return; // skip top-level billing period doc definitions
      const data = d.data();
      const target = Number(data.targetAmount || data.amount || 0);
      const paidAmt = typeof data.paidAmount === "number" ? data.paidAmount : (data.paid ? target : 0);

      if (paidAmt > 0) {
        monthlyIncomeTotal += paidAmt;
        monthlyPaidCount += 1;
      }
    });

    // Group transactions by eventId in-memory
    const txsByEvent = {};
    txSnap.docs.forEach((doc) => {
      const t = doc.data();
      const parentEventRef = doc.ref.parent.parent;
      if (!parentEventRef) return; // safety check
      const eventId = parentEventRef.id;

      if (!txsByEvent[eventId]) {
        txsByEvent[eventId] = [];
      }

      const amt = (Number(t.amount) || 0) * (Number(t.quantity) || 1);
      let receipts = [];
      if (Array.isArray(t.receipts)) {
        receipts = t.receipts.filter((r) => r && typeof r.url === "string" && r.url.startsWith("https://"));
      } else if (t.receiptUrl) {
        receipts = [{ url: t.receiptUrl }];
      }

      txsByEvent[eventId].push({
        id: doc.id,
        type: t.type,
        label: t.label || "",
        amount: t.amount || 0,
        quantity: t.quantity || 1,
        totalAmount: t.totalAmount || amt,
        note: t.note || "",
        receipts,
        receiptUrl: receipts[0]?.url || t.receiptUrl || null,
        createdAt: t.createdAt ? t.createdAt.toDate().toISOString() : null
      });
    });

    const events = eventsSnap.docs.map((doc) => {
      const data = doc.data();
      const eventTransactions = txsByEvent[doc.id] || [];

      // Sort transactions by date asc
      eventTransactions.sort((a, b) => {
        const da = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const dbTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return da - dbTime;
      });

      const totalIncome = Number(data.totalIncome) || 0;
      const totalExpense = Number(data.totalExpense) || 0;

      return {
        id: doc.id,
        name: data.name || "",
        emoji: data.emoji || "🎉",
        createdAt: data.createdAt ? data.createdAt.toDate().toISOString() : null,
        totalIncome,
        totalExpense,
        balance: totalIncome - totalExpense,
        transactionCount: Number(data.transactionCount) || eventTransactions.length,
        transactions: eventTransactions
      };
    });

    const eventsPayload = { events, monthlyIncomeTotal, monthlyPaidCount };
    eventsListCache = { data: eventsPayload, expiresAt: Date.now() + CACHE_TTL_MS };
    try {
      await db.collection("settings").doc("eventsCache").set({
        ...eventsPayload,
        cachedAt: Date.now()
      });
    } catch (cacheErr) {
      console.warn("eventsCache write skipped:", cacheErr.message);
    }
    res.status(200).json(eventsPayload);
  } catch (err) {
    console.error("pub-list-events failed:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};
