import { systemStatus } from "./utils/systemStatus.js";
import dotenv from "dotenv";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { observeRuntime } from "./utils/runtimeMetrics.js";
import connectDB from "./config/db.js";
import { createDatabaseHealth } from "./utils/databaseHealth.js";
import systemRoutes from "./routes/system.route.js";
import socialWebhookRoutes from "./routes/socialWebhook.route.js";
import { CLIENT_ORIGINS } from "./utils/socket.js";
import { trackVisitor } from "./middleware/analytics.middleware.js";
import { comingSoonGate } from "./middleware/comingSoon.middleware.js";
import { captureException } from "./utils/sentry.js";
import { MongoRateLimitStore } from "./utils/rateLimitStore.js";
import { inboxOrigin } from "./utils/inboxOrigin.js";
import { initSentry } from "./utils/sentry.js";

dotenv.config();

/*
  Initialised here rather than only in `index.js`.

  `index.js` is the local HTTP server. Vercel loads `api/index.js`, which
  imports this file and never touches that one — so in production `initSentry`
  was never called, `enabled` stayed false, and every `captureException` in
  this file and in `wrappers.js` was a no-op. The comment in `wrappers.js`
  says "Sentry gets the full stack" while the client gets a generic message;
  in production nobody got either, and the only trace of a 500 was a line in
  the Vercel log.

  Idempotent, and it reads `SENTRY_DSN` itself, so calling it from both entry
  points is safe and a deployment without the variable is unaffected.
*/
initSentry();

const database = createDatabaseHealth({
  connect: connectDB,
  seed: async () => {
    const { seedRoles } = await import("./models/role.model.js");
    await seedRoles();
  },
});

// Warm startup when possible. Readiness also awaits the actual connection, so
// a check during a cold start can distinguish "waiting" from a failed handshake.
void database.ensure().catch(() => {});

const app = express();
app.use(observeRuntime);

// Vercel puts the function behind its edge proxy, so req.ip is the proxy's
// address unless we trust one hop. Without this every visitor shares a single
// rate-limit bucket — 10 failed logins from anyone would lock out the whole
// site via the auth limiter. `1` (not `true`) because express-rate-limit
// rejects a fully permissive setting, which would let clients spoof
// X-Forwarded-For and bypass the limiter entirely.
app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }),
);

const extraOrigins = (process.env.CLIENT_URL || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// The old entry here was `https://*.vercel.app`, which matches every
// deployment on Vercel — not just ours. Combined with credentials: true, any
// person who deployed anything to Vercel could make authenticated
// cross-origin calls with a logged-in customer's cookies.
//
// Preview deploys still need a wildcard, so scope it to this project's
// prefix: that covers production (blgomla.vercel.app) and every preview
// (blgomla-<hash>-<team>.vercel.app) without admitting strangers. Override
// with VERCEL_PROJECT_PREFIX if the project is ever renamed.
const vercelProjectPrefix = process.env.VERCEL_PROJECT_PREFIX || "blgomla";
const isolatedDeployment = process.env.BELGMLA_DEPLOYMENT_ENV === "staging" || process.env.VERCEL_ENV === "preview";

function stagingFrontendOrigin(value) {
  try {
    const url = new URL(value);
    const productionHosts = ["belgmla.com", "www.belgmla.com", "inbox.belgmla.com", "blgomla.vercel.app", "blgomla-api.vercel.app"];
    if (url.protocol === "https:" && value === url.origin && !productionHosts.includes(url.hostname)) {
      return url.origin;
    }
  } catch {
    // A missing or invalid value leaves browser access closed.
  }
}

const stagingOrigin = isolatedDeployment ? stagingFrontendOrigin(process.env.BELGMLA_STAGING_FRONTEND_ORIGIN) : undefined;

const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
  // Live storefront. Listed explicitly rather than relying solely on
  // CLIENT_URL so a missing env var can't take the site down.
  "https://belgmla.com",
  "https://www.belgmla.com",
  ...extraOrigins,
  ...CLIENT_ORIGINS,
  `https://${vercelProjectPrefix}*.vercel.app`,
].filter(Boolean);

const isOriginAllowed = (origin) => {
  if (isolatedDeployment) return origin === stagingOrigin;
  return allowedOrigins.some((allowed) => {
    if (allowed.includes("*")) {
      // `[^.]*` keeps the wildcard inside a single DNS label, so
      // `https://evil.attacker.com.vercel.app` can't slip through a pattern
      // that was only meant to match one more level of subdomain.
      const regex = new RegExp(
        "^" + allowed.replace(/\./g, "\\.").replace(/\*/g, "[^.]*") + "$",
      );
      return regex.test(origin);
    }
    return allowed === origin;
  });
};

app.use(
  cors((req, callback) => {
    const origin = req.get("origin");
    const fromInbox = origin && origin === inboxOrigin();
    if (origin && !isOriginAllowed(origin) && !(fromInbox && /^\/api\/social-inbox(?:\/|$)/.test(req.path))) {
      return callback(Object.assign(new Error("Not allowed by CORS"), { status: 403 }));
    }
    return callback(null, {
      origin: true,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
    });
  }),
);

/**
 * Keep the bytes, not just the parsed object.
 *
 * Meta signs the webhook body with the app secret, and the signature is over
 * exactly what was sent. `JSON.parse` followed by `JSON.stringify` does not
 * reproduce it — key order, unicode escapes and whitespace all move — so the
 * only way to check the signature is to hold on to the original buffer while
 * it is still in hand. Costs nothing for every other route.
 */
app.use(
  express.json({
    limit: "10mb",
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(cookieParser());

const healthIdentity = () => ({
  service: "blgomla-api",
  uptime: Math.round(process.uptime()),
  commit: (process.env.VERCEL_GIT_COMMIT_SHA || process.env.BELGMLA_REVISION || "unknown").slice(0, 7),
  env: process.env.VERCEL_ENV || "local",
  ts: new Date().toISOString(),
});

// Liveness stays independent of Mongo, including when the process is warming.
app.get(["/api/_ping", "/api/v1/live"], (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, ...healthIdentity(), ts: req.path === "/api/_ping" ? Date.now() : new Date().toISOString() });
});

// Retain the original monitor path. Readiness requires a bounded real ping.
app.get(["/api/v1/health", "/api/v1/ready"], async (_req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    await database.ready();
    return res.json({ ok: true, ...healthIdentity(), db: "connected" });
  } catch {
    res.set("Retry-After", "5");
    return res.status(503).json({ ok: false, ...healthIdentity(), db: "unavailable" });
  }
});

/**
 * Social webhooks — WhatsApp, Instagram, Messenger, TikTok.
 *
 * Mounted here, above the rate limiter and the coming-soon gate, because none
 * of those three middlewares is meant for machine callers: the limiter would
 * 429 Meta on a busy evening and Meta answers a 429 by disabling the
 * subscription, the gate would hand the verification GET a splash page, and
 * the visitor tracker would file Meta's servers as shoppers. Authenticity is
 * checked inside, per request, against the app secret.
 *
 * The routes open their own DB connection, so they do not need the ensureDB
 * middleware further down either.
 */
app.use("/api/social", socialWebhookRoutes);

/*
  The image migration gets its own ceiling.

  The global limit is 1,000 requests per fifteen minutes per IP — about one a
  second — and it is the right shape for a storefront. It is the wrong shape
  for moving a catalogue: 17,000 photographs have to be handed to this API one
  at a time, so at the global rate the migration alone needs more than four
  hours of doing nothing else, and the shop's own browser tabs spend the same
  budget.

  What happened in practice was worse than slow. The courier burned the window
  in about three minutes and then took 429 for the remaining twelve, on every
  request, from all six of its workers — so it looked like it was working and
  moved nothing.

  These routes are behind protectRoute and adminRoute, so the traffic they
  admit is an administrator doing a bulk operation on their own shop. The limit
  is still there, just sized for that job rather than for browsing. An
  unauthenticated caller reaches the same 401 it always did, one JWT check
  later, and is still bounded.
*/
const MIGRATION_PATH = /^\/api\/upload\/migration\//;

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: "Too many requests from this IP, please try again later",
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => MIGRATION_PATH.test(req.path),
  // Shared across instances — the default memory store gives every warm
  // Lambda its own counter, which makes the limit meaningless on Vercel.
  store: new MongoRateLimitStore({ prefix: "rl:global" }),
});

const migrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // Enough to finish in one sitting with room to spare, and still a ceiling.
  max: 20000,
  message: "Too many migration requests from this IP, please try again later",
  standardHeaders: true,
  legacyHeaders: false,
  store: new MongoRateLimitStore({ prefix: "rl:migration" }),
});

app.get("/api/v1/system-status", limiter, async (_req, res) => {
  res.set("Cache-Control", "no-store");
  const result = await systemStatus(database, healthIdentity());
  return res.status(result.ok ? 200 : 503).json(result);
});
app.use(async (req, res, next) => {
  try {
    await database.ensure();
    next();
  } catch {
    res.set({ "Retry-After": "5", "Cache-Control": "no-store" });
    res.status(503).json({ success: false, message: "Database temporarily unavailable. Please retry shortly." });
  }
});

app.use(limiter);
// A string prefix rather than the regex above: app.use() treats a RegExp
// differently across Express majors, and this mount has to be exact.
app.use("/api/upload/migration", migrationLimiter);

app.use(comingSoonGate);

app.use(trackVisitor);

// Cache-Control for public, read-only GETs that change rarely.
// Browser keeps for 60s; Vercel CDN keeps for 5 min and serves stale up to
// 1h while it revalidates in the background. Anonymous GETs only — anything
// authenticated (cookies present) bypasses the cache.
const cacheablePrefixes = [
  "/api/home-feed",
  "/api/products",
  "/api/brands",
  "/api/categories",
  "/api/collections",
  "/api/advertisements",
  "/api/social-proof",
  "/api/coupons/public",
  "/api/mosaic-cards/active",
];
app.use((req, res, next) => {
  if (req.method !== "GET") return next();
  const isCacheable = cacheablePrefixes.some((p) => req.path.startsWith(p));
  if (!isCacheable) return next();
  // Skip cache for authenticated requests (they may see admin/vendor data)
  if (req.headers.cookie && req.headers.cookie.includes("accessToken")) return next();
  // The shape of the shop is edited by hand and the person editing it expects
  // to see the result. Categories and brands are what the menu is built from,
  // and five minutes of edge cache means an operator reorders the menu, looks
  // at the site, and finds their change missing with nothing to tell them why.
  // Thirty seconds is short enough to feel immediate and long enough to still
  // absorb the traffic these two endpoints get.
  const editorial = req.path.startsWith("/api/categories") || req.path.startsWith("/api/brands");
  res.setHeader(
    "Cache-Control",
    editorial
      ? "public, max-age=0, s-maxage=30, stale-while-revalidate=300"
      : "public, max-age=60, s-maxage=300, stale-while-revalidate=3600"
  );
  next();
});

app.use("/api", systemRoutes);

app.get("/", (req, res) => {
  res.json({ ok: true, service: "blgomla-api" });
});

app.use((err, req, res, next) => {
  console.error("Unhandled error:", err.message);
  if (!err.status || err.status >= 500) {
    captureException(err, { path: req.originalUrl, method: req.method });
  }
  /*
    Mask the message only when nobody chose it.

    This replaced *every* message in production, including the ones the
    application had just written on purpose. The DB middleware above sets
    `err.status = 503` and "Database temporarily unavailable. Please retry
    shortly." precisely so a monitor can page on it and the client can offer a
    retry — and the client got "Internal Server Error" instead. A malformed
    JSON body or an over-size payload gave 400 or 413 with the same text, so
    the storefront's validation copy never fired.

    The test is whether `err.status` was set, not whether it is below 500. An
    error the application classified carries a message the application wrote;
    an unclassified one is an uncaught throw, and its message is the only kind
    that can leak an internal detail. That is why 503 keeps its text here.

    `wrappers.js` masks on `status >= 500` instead, and that is right there:
    it wraps controller bodies, where the common case is a genuine throw that
    it assigns 500 to itself. This handler sees what middleware deliberately
    classified on the way past.
  */
  const status = err.status || 500;
  const hide = process.env.NODE_ENV === "production" && !err.status;
  res.status(status).json({
    success: false,
    message: hide ? "Internal Server Error" : err.message,
  });
});

export default app;
