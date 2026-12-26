import cookieParser from "cookie-parser";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { runCleanup } from "./cleanup.js";
import {
  sendPlanEndingEmails,
  sendRenewalReminders,
} from "./payments/reminders.js";
import { env } from "./env.js";
import { accountRouter } from "./routes/account.js";
import { adminRouter } from "./routes/admin.js";
import { applicationsRouter, readinessRouter } from "./routes/applications.js";
import { authRouter } from "./routes/auth.js";
import { emailsRouter } from "./routes/emails.js";
import { interviewRouter } from "./routes/interview.js";
import { paymentsRouter, stripeWebhook } from "./routes/payments.js";
import { planRouter } from "./routes/plan.js";
import { profileRouter } from "./routes/profile.js";
import { savedRouter } from "./routes/saved.js";
import { schoolsRouter } from "./routes/schools.js";

/**
 * The DentiVara REST API. Built by a function (not at import) so tests can create an app
 * without opening a port.
 */
export function createApp() {
  const app = express();
  app.disable("x-powered-by");

  // The API only answers with JSON: it may not be framed, sniffed as another type, or run
  // anything. (Pages get their own headers from the frontend.)
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });

  // Stripe's payment messages: the signature is checked on the exact bytes sent, so this one
  // route reads the body raw, before the JSON parser.
  app.post(
    "/api/payments/webhook",
    express.raw({ type: "*/*", limit: "1mb" }),
    stripeWebhook,
  );

  // Only JSON bodies are accepted; with the SameSite=Lax session cookie this also blocks
  // cross-site form posts.
  app.use(express.json({ limit: "10kb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  // Vercel Cron calls this daily (see vercel.json) with "Authorization: Bearer $CRON_SECRET".
  // On a long-running server, server.ts runs the same clean-up on a timer instead.
  app.get("/api/cron/cleanup", async (req, res, next) => {
    if (
      !env.CRON_SECRET ||
      req.get("authorization") !== `Bearer ${env.CRON_SECRET}`
    ) {
      res.status(401).json({ error: "Unauthorized." });
      return;
    }
    try {
      const cleaned = await runCleanup();
      // The same daily run sends the "your plan renews soon" and "ends soon" emails.
      res.json({
        ...cleaned,
        renewalReminders: await sendRenewalReminders(),
        planEndingEmails: await sendPlanEndingEmails(),
      });
    } catch (error) {
      next(error);
    }
  });
  app.use("/api/auth", authRouter);
  app.use("/api/schools", schoolsRouter);
  app.use("/api/saved", savedRouter);
  app.use("/api/profile", profileRouter);
  app.use("/api/applications", applicationsRouter);
  app.use("/api/readiness", readinessRouter);
  app.use("/api/interview-prep", interviewRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/account", accountRouter);
  app.use("/api/emails", emailsRouter);
  app.use("/api/plan", planRouter);
  app.use("/api/payments", paymentsRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found." });
  });
  app.use(errorHandler);
  return app;
}

/** Default export used by Vercel, which runs the app as a serverless function. */
export default createApp();

/**
 * The database is too busy right now: no free connection in time (src/db.ts), or the Supabase
 * pooler is full. Temporary, so it's a 503 the visitor can retry rather than a 500.
 */
const DATABASE_BUSY =
  /timeout exceeded when trying to connect|connection terminated due to connection timeout|max client connections reached|too many clients|remaining connection slots are reserved/i;

export function isDatabaseBusy(error: unknown) {
  for (let e = error, depth = 0; e && depth < 4; depth++) {
    if (DATABASE_BUSY.test(String((e as { message?: unknown }).message ?? "")))
      return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Malformed JSON (400) and oversized bodies (413, e.g. a 10,000-character password) are the
 * client's fault and get a clear answer; a busy database gets a retryable 503; anything else
 * is logged and hidden (500).
 */
function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  // Express recognises error handlers by their four parameters.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
) {
  if (
    error instanceof SyntaxError &&
    (error as { type?: string }).type === "entity.parse.failed"
  ) {
    res.status(400).json({ error: "Request body must be valid JSON." });
    return;
  }
  if ((error as { type?: string } | null)?.type === "entity.too.large") {
    const message = "That's too much text. Please shorten what you entered.";
    // `message` is what the sign-in forms show; `error` is what the other pages read.
    res.status(413).json({ error: message, message });
    return;
  }
  if (isDatabaseBusy(error)) {
    console.warn("Database busy:", (error as Error).message);
    const message =
      "We're very busy right now. Please wait a few seconds and try again.";
    res.setHeader("Retry-After", "5");
    res.status(503).json({ error: message, message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "Something went wrong. Please try again." });
}
