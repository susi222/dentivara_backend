import path from "node:path";
import { config } from "dotenv";
import { z } from "zod";

// backend/.env.local (local overrides) then backend/.env, whatever the working directory.
const root = path.resolve(import.meta.dirname, "..");
config({
  path: [path.join(root, ".env.local"), path.join(root, ".env")],
  quiet: true,
});

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  // Optional at import time so unit tests run without a database; getPrisma() requires it.
  DATABASE_URL: z.string().min(1).optional(),
  // Database connections per server instance (see src/db.ts).
  DB_POOL_MAX: z.coerce.number().int().min(1).max(20).default(5),
  // Shared secret Vercel Cron sends to /api/cron/cleanup. The route is disabled when unset.
  CRON_SECRET: z.string().min(16).optional(),

  // Email (password reset codes). "smtp" (e.g. Gmail with an App Password) or "resend". Unset:
  // nothing is sent and, outside production, the email is printed in the server console.
  EMAIL_PROVIDER: z.enum(["smtp", "resend"]).optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  // The sender, e.g. "DentiVara <no-reply@mail.dentivara.com>".
  EMAIL_FROM: z.string().min(3).optional(),
  // End-to-end tests only: with NODE_ENV=test, every emailed verification code is this one
  // (the tests can't read the emails). Ignored in development and production.
  TEST_EMAIL_CODE: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
  // TEMPORARY, for QA: a 6-digit code that confirms ANY email at sign-up, in every environment
  // (live too). Leave it unset to turn it off; remove it when QA is done. Wrong tries still count
  // toward each code's limit, and every use is in the activity log.
  MASTER_EMAIL_CODE: z
    .string()
    .regex(/^\d{6}$/, { error: "MASTER_EMAIL_CODE must be 6 digits." })
    .optional(),

  // Online payments with Stripe (src/payments). Leave the key unset to turn payments off (the
  // My plan page then asks people to email us). Test keys ("sk_test_…") move no real money.
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_(test|live)_\w+$/, {
      error: "STRIPE_SECRET_KEY must be a Stripe secret key (sk_test_…).",
    })
    .optional(),
  // The signing secret of the webhook ("whsec_…"): proves a message really came from Stripe.
  STRIPE_WEBHOOK_SECRET: z.string().startsWith("whsec_").optional(),
  // A live key ("sk_live_…", real money) is refused unless this is "true".
  STRIPE_ALLOW_LIVE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // End-to-end tests only: with NODE_ENV=test, Stripe calls go to this stand-in server instead
  // of Stripe (http://127.0.0.1:12111). Ignored in development and production.
  STRIPE_TEST_API_URL: z.url().optional(),
  // The frontend's address, where Stripe sends people back after paying.
  APP_URL: z.url().default("http://localhost:3000"),
});

export const env = schema.parse(process.env);
