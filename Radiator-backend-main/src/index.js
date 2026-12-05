import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import path from "path";

// Resolve .env relative to this file so the server works from any cwd
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

import { connectDB } from "./config/db.js";
import { seedSuperAdmin } from "./dao/user.dao.js";
import { ensureIndexes, ensureUsersUniqueIndex } from "./config/ensureIndexes.js";
import authRoutes from "./routes/auth.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import publicRoutes from "./routes/public.routes.js";
import settingsRoutes from "./routes/settings.routes.js";
import radiatorRoutes, { mechanicRouter } from "./routes/radiator.routes.js";
import autobillRoutes, { autoMechanicRouter } from "./routes/autobill.routes.js";
import inventoryRoutes from "./routes/inventory.routes.js";
import bonusRoutes from "./routes/bonus.routes.js";
import expenseRoutes from "./routes/expense.routes.js";
import auditRoutes from "./routes/audit.routes.js";
import employeeRoutes from "./routes/employee.routes.js";
import salaryRoutes from "./routes/salary.routes.js";
import engbillRoutes from "./routes/engbill.routes.js";
import tyrebillRoutes, { tyreMechanicRouter } from "./routes/tyrebill.routes.js";
import whatsappRoutes from "./routes/whatsapp.routes.js";
import webhookRoutes from "./routes/webhook.routes.js";
import { startScheduler } from "./jobs/scheduler.js";
import { backfillSettingsShape } from "./migrations/backfillSettingsShape.js";

const app = express();

// Behind a reverse proxy (Caddy/nginx terminating TLS), trust the first hop so
// express-rate-limit and logs see the real client IP instead of the proxy's.
// Set TRUST_PROXY=1 in that environment; leave unset when exposed directly.
if (process.env.TRUST_PROXY) {
  app.set("trust proxy", Number(process.env.TRUST_PROXY) || 1);
}

// CORS: if ALLOWED_ORIGINS is set (comma-separated list), restrict to those
// origins; otherwise allow all (local dev, or before the frontend origin is
// known). Set ALLOWED_ORIGINS=https://your-site.netlify.app on the host to
// lock it down. JWT travels in the Authorization header (not cookies), so the
// open default is not a credential-leak risk.
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use(
  cors(
    allowedOrigins.length
      ? {
          origin(origin, cb) {
            // Allow non-browser clients (no Origin header) and listed origins.
            if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
            cb(new Error("Not allowed by CORS"));
          },
        }
      : undefined
  )
);
// A company backup being restored can be far larger than any normal request; only that super-admin route gets the room.
const jsonBody = express.json({ limit: "2mb" });
const backupBody = express.json({ limit: "100mb" }); // a whole company (images included) in one request
// Provider webhooks are signed over the exact bytes sent, so they stay raw (kept on req.rawBody) and are parsed by the route.
const webhookBody = express.raw({ type: "*/*", limit: "2mb" });
app.use((req, res, next) => {
  if (/^\/webhooks\/whatsapp\//.test(req.path)) {
    return webhookBody(req, res, (err) => {
      if (!err) req.rawBody = req.body;
      next(err);
    });
  }
  return (/^\/admin\/clients\/[^/]+\/backup\/import$/.test(req.path) ? backupBody : jsonBody)(req, res, next);
});

app.get("/", (req, res) => {
  res.json({ success: true, message: "Welcome to Radiator API 🚗🔥" });
});

app.use("/auth", authRoutes);
app.use("/admin", adminRoutes);
app.use("/public", publicRoutes);
app.use("/settings", settingsRoutes);
app.use("/radiators", radiatorRoutes);
app.use("/mechanic", mechanicRouter);
app.use("/autobills", autobillRoutes);
app.use("/auto-mechanic", autoMechanicRouter);
app.use("/inventory", inventoryRoutes);
app.use("/bonus", bonusRoutes);
app.use("/expenses", expenseRoutes);
app.use("/audit", auditRoutes);
app.use("/employees", employeeRoutes);
app.use("/salary", salaryRoutes);
app.use("/engbills", engbillRoutes);
app.use("/tyrebills", tyrebillRoutes);
app.use("/tyre-mechanic", tyreMechanicRouter);
app.use("/whatsapp", whatsappRoutes);
app.use("/webhooks", webhookRoutes);

// 404 for unknown routes
app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

// Global error handler — keeps route handlers free of response formatting
app.use((err, req, res, next) => {
  console.error("API Error:", err.message);
  // Honor explicit statuses from boundary validation (err.statusCode = 400, etc.).
  const status = err.statusCode || (["Radiator not found", "Automobile bill not found"].includes(err.message) ? 404 : 500);
  // Don't leak internal error text on 5xx.
  const message = status >= 500 ? "Internal server error" : (err.message || "Request failed");
  res.status(status).json({ success: false, message });
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, async () => {
  console.log(`🚀 Server running on port ${PORT}`);
  try {
    await connectDB();
    await ensureIndexes();
    await seedSuperAdmin();
    // Safe post-migration; tolerant during the pre-migration window where two
    // untagged admins could transiently collide.
    try {
      await ensureUsersUniqueIndex();
    } catch (e) {
      console.warn("Deferred users unique index (run migration):", e.message);
    }
    // Idempotent — only ever sets a field that's provably absent. Safe to run
    // on every boot so new additive settings keys reach existing tenants
    // without a separate manual deploy step.
    try {
      await backfillSettingsShape();
    } catch (e) {
      console.warn("Settings-shape backfill failed (will retry next boot):", e.message);
    }
    // Retries, receipt fallbacks and owner summaries (one API instance is assumed, see DEPLOYMENT.md).
    if (process.env.NODE_ENV !== "test") startScheduler();
  } catch (err) {
    console.error("Startup error (DB/seed):", err.message);
  }
});
