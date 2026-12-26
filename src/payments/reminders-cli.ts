/**
 * Tries the plan emails on your own computer by pretending it's another day, for one person:
 *
 *   npm run reminders:test -- --date 2027-11-30 --email you@example.com [--again]
 *
 * Sends what the daily job would send that day, to that email only (really sent, if an email
 * provider is set). --again first clears the "already sent" marks for that person, so the same
 * test can be repeated. Refuses to run in production or against the live database.
 */
import fs from "node:fs";
import path from "node:path";
import { parse } from "dotenv";
import { getPrisma } from "../db.js";
import { env } from "../env.js";
import { PAID_PLANS, PLANS, isPaidPlan, planEnd } from "../plans/catalog.js";
import { RENEWING_STATUSES } from "../plans/queries.js";
import {
  ENDING_DAYS,
  REMINDER_DAYS,
  sendPlanEndingEmails,
  sendRenewalReminders,
} from "./reminders.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const day = (date: Date) =>
  date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
const iso = (date: Date) => date.toISOString().slice(0, 10);

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

/** True when DATABASE_URL is the live one (from .env.live), compared without printing it. */
function pointsAtLive(): boolean {
  const file = path.resolve(import.meta.dirname, "../../.env.live");
  if (!fs.existsSync(file)) return false;
  const live = parse(fs.readFileSync(file)).DATABASE_URL;
  return Boolean(live) && live === env.DATABASE_URL;
}

async function main() {
  const date = arg("date");
  const email = arg("email")?.trim().toLowerCase();
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !email?.includes("@")) {
    fail(
      "Usage: npm run reminders:test -- --date 2027-11-30 --email you@example.com [--again]",
    );
  }
  if (env.NODE_ENV === "production" || process.env.VERCEL) {
    fail("Refused: this test is for your own computer, not the live site.");
  }
  if (pointsAtLive()) {
    fail("Refused: the database is the live one. Use your local .env.local.");
  }
  const now = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(now.getTime())) fail(`"${date}" isn't a date.`);

  const prisma = getPrisma();
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, email: true },
  });
  if (!user) fail(`No account with the email ${email} in this database.`);

  if (process.argv.includes("--again")) {
    await prisma.subscription.updateMany({
      where: { userId: user.id },
      data: { remindedPeriod: null },
    });
    await prisma.purchase.updateMany({
      where: { userId: user.id },
      data: { endingRemindedAt: null },
    });
  }

  console.log(`\nPretending today is ${day(now)}, for ${user.email} only.`);
  if (!env.EMAIL_PROVIDER) {
    console.log("(No email provider set: emails are printed below, not sent.)");
  }
  const renewals = await sendRenewalReminders(now, { onlyEmail: user.email });
  const endings = await sendPlanEndingEmails(now, { onlyEmail: user.email });
  console.log(`\n"Your plan renews soon" emails sent: ${renewals}`);
  console.log(
    `"Your plan ends in ${ENDING_DAYS} days" emails sent: ${endings}`,
  );

  // What this person has, and which dates would send each email.
  const plans = await prisma.purchase.findMany({
    where: {
      userId: user.id,
      item: { in: PAID_PLANS },
      endedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { expiresAt: "asc" },
    select: { item: true, expiresAt: true, cancelledAt: true },
  });
  const subs = await prisma.subscription.findMany({
    where: { userId: user.id, status: { in: RENEWING_STATUSES } },
    select: { plan: true, renews: true, anchorAt: true, periodsPaid: true },
  });
  console.log("\nTheir plans:");
  if (plans.length === 0) console.log("  None running (Free).");
  for (const p of plans) {
    if (!isPaidPlan(p.item) || !p.expiresAt) continue;
    const sub = subs.find((s) => s.plan === p.item && s.renews);
    const name = PLANS[p.item].name;
    if (p.cancelledAt) {
      console.log(
        `  ${name}: cancelled, ends ${day(p.expiresAt)} (no emails).`,
      );
    } else if (sub) {
      const chargeOn = new Date(
        planEnd(
          sub.anchorAt,
          sub.periodsPaid * PLANS[p.item].months,
        ).getTime() + 1,
      );
      console.log(
        `  ${name}: auto-renew ON, next charge ${day(chargeOn)}.` +
          (p.item === "monthly"
            ? " (Monthly gets no reminder.)"
            : ` Reminder from --date ${iso(new Date(chargeOn.getTime() - REMINDER_DAYS * DAY_MS))}.`),
      );
    } else {
      console.log(
        `  ${name}: auto-renew OFF, last day ${day(p.expiresAt)}. "Ends soon" email from --date ${iso(new Date(p.expiresAt.getTime() - ENDING_DAYS * DAY_MS + 1))}.`,
      );
    }
  }
  console.log(
    "\nEach email goes once. To send it again, add --again. Sent emails are listed on the admin Activity page.\n",
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
