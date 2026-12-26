/**
 * Emails before a plan's end, sent by the daily job (src/cleanup.ts). Both are account emails,
 * so they're sent whatever the user chose for the optional emails, and each is in Activity.
 * - "Your plan renews soon": REMINDER_DAYS before a yearly plan (Yearly, Pro, Premium) renews
 *   by itself, so nobody is charged a year's price by surprise (some US states require this).
 *   Monthly plans get no reminder. Once per period.
 * - "Your plan ends in 7 days": ENDING_DAYS before a plan without auto-renew ends, any paid
 *   plan, unless it was cancelled or a later plan takes over. Once per purchase.
 */
import { recordActivity } from "../audit/log.js";
import { canReceiveEmail } from "../auth/email-verification.js";
import { getPrisma } from "../db.js";
import { sendEmail, type Email } from "../email/send.js";
import { env } from "../env.js";
import { isPaidPlan, PAID_PLANS, planEnd, PLANS } from "../plans/catalog.js";
import { RENEWING_STATUSES } from "../plans/queries.js";

/** How many days before a yearly renewal the reminder goes out. */
export const REMINDER_DAYS = 30;

/** How many days before a plan without auto-renew ends the "ends soon" email goes out. */
export const ENDING_DAYS = 7;

/** Only this person (the test command), or everyone (the daily job). */
export type ReminderOptions = { onlyEmail?: string };

const onlyUser = (options: ReminderOptions) =>
  options.onlyEmail
    ? { email: { equals: options.onlyEmail, mode: "insensitive" as const } }
    : {};

const DAY_MS = 24 * 60 * 60 * 1000;

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const day = (date: Date) =>
  date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

/** The email's page: a heading, paragraphs (HTML, already escaped) and a My plan button. */
function emailPage(heading: string, paragraphs: string[], button: string) {
  const link = `${env.APP_URL}/plan`;
  return `<!doctype html>
<html><body style="margin:0;background:#f3f9fd;font-family:Arial,Helvetica,sans-serif;color:#0b1f33">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px">
        <tr><td>
          <p style="margin:0 0 4px;font-size:20px;font-weight:bold;color:#0369a1">DentiVara</p>
          <h1 style="margin:16px 0 12px;font-size:22px">${escapeHtml(heading)}</h1>
          ${paragraphs.map((p) => `<p style="margin:0 0 12px;line-height:1.5">${p}</p>`).join("\n          ")}
          <p style="margin:8px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#0b1f33;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:999px">${escapeHtml(button)}</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

/** "Your plan ends in 7 days" (a plan without auto-renew). `lastDay`: its last moment. */
export function planEndingEmail(
  to: string,
  firstName: string,
  plan: string,
  lastDay: Date,
): Email {
  const name = firstName.trim() || "there";
  const link = `${env.APP_URL}/plan`;
  const last = day(lastDay);
  return {
    to,
    subject: `Your DentiVara ${plan} plan ends on ${last}`,
    text: [
      `Hi ${name},`,
      "",
      `Your ${plan} plan ends at the end of ${last}. It won't renew, so nothing more is charged.`,
      "",
      "After that your account moves to the Free plan. Your profile, saved schools and progress stay.",
      "",
      `To keep your plan, turn on auto-renew or choose a plan on My plan: ${link}`,
      "",
      "DentiVara",
    ].join("\n"),
    html: emailPage(
      `Your plan ends on ${last}`,
      [
        `Hi ${escapeHtml(name)},`,
        `Your <strong>${escapeHtml(plan)}</strong> plan ends at the end of <strong>${escapeHtml(last)}</strong>. It won't renew, so nothing more is charged.`,
        "After that your account moves to the Free plan. Your profile, saved schools and progress stay.",
        "To keep your plan, turn on auto-renew or choose a plan on My plan.",
      ],
      "Keep my plan",
    ),
  };
}

/** The reminder email. */
export function renewalReminderEmail(
  to: string,
  firstName: string,
  plan: string,
  priceCents: number,
  chargeOn: Date,
): Email {
  const name = firstName.trim() || "there";
  const price = `$${(priceCents / 100).toLocaleString("en-US")}`;
  const link = `${env.APP_URL}/plan`;
  return {
    to,
    subject: `Your DentiVara ${plan} plan renews on ${day(chargeOn)}`,
    text: [
      `Hi ${name},`,
      "",
      `Your ${plan} plan renews automatically on ${day(chargeOn)}. Your card will be charged ${price} for another year.`,
      "",
      `Nothing to do if you'd like to keep it. To stop the renewal, turn off auto-renew on My plan before then: ${link}`,
      "",
      "DentiVara",
    ].join("\n"),
    html: `<!doctype html>
<html><body style="margin:0;background:#f3f9fd;font-family:Arial,Helvetica,sans-serif;color:#0b1f33">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px">
        <tr><td>
          <p style="margin:0 0 4px;font-size:20px;font-weight:bold;color:#0369a1">DentiVara</p>
          <h1 style="margin:16px 0 12px;font-size:22px">Your plan renews on ${escapeHtml(day(chargeOn))}</h1>
          <p style="margin:0 0 12px;line-height:1.5">Hi ${escapeHtml(name)},</p>
          <p style="margin:0 0 12px;line-height:1.5">Your <strong>${escapeHtml(plan)}</strong> plan renews automatically on <strong>${escapeHtml(day(chargeOn))}</strong>. Your card will be charged <strong>${escapeHtml(price)}</strong> for another year.</p>
          <p style="margin:0 0 20px;line-height:1.5">Nothing to do if you'd like to keep it. To stop the renewal, turn off auto-renew on My plan before then.</p>
          <p style="margin:0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#0b1f33;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:999px">Open My plan</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
  };
}

/** Sends the reminders due now. Returns how many were sent. */
export async function sendRenewalReminders(
  now = new Date(),
  options: ReminderOptions = {},
): Promise<number> {
  const prisma = getPrisma();
  const subscriptions = await prisma.subscription.findMany({
    where: {
      renews: true,
      status: { in: RENEWING_STATUSES },
      plan: { in: ["yearly", "pro", "premium"] },
      userId: { not: null },
      user: onlyUser(options),
    },
    select: {
      id: true,
      plan: true,
      anchorAt: true,
      periodsPaid: true,
      remindedPeriod: true,
      user: {
        select: { id: true, email: true, firstName: true, lastName: true },
      },
    },
  });
  let sent = 0;
  for (const sub of subscriptions) {
    if (!isPaidPlan(sub.plan) || !sub.user) continue;
    if (sub.remindedPeriod === sub.periodsPaid) continue;
    const info = PLANS[sub.plan];
    const chargeOn = new Date(
      planEnd(sub.anchorAt, sub.periodsPaid * info.months).getTime() + 1,
    );
    const left = chargeOn.getTime() - now.getTime();
    if (left <= 0 || left > REMINDER_DAYS * DAY_MS) continue;
    // Claim it first, so two runs at once send it only once.
    const claimed = await prisma.subscription.updateMany({
      where: {
        id: sub.id,
        OR: [
          { remindedPeriod: null },
          { remindedPeriod: { not: sub.periodsPaid } },
        ],
      },
      data: { remindedPeriod: sub.periodsPaid },
    });
    if (claimed.count === 0 || !canReceiveEmail(sub.user.email)) continue;
    try {
      await sendEmail(
        renewalReminderEmail(
          sub.user.email,
          sub.user.firstName,
          info.name,
          info.priceCents,
          chargeOn,
        ),
      );
      sent += 1;
      await recordActivity({
        action: "renewal_reminder_sent",
        target: person(sub.user),
        detail: `${info.name}: renews ${day(chargeOn)}`,
      });
    } catch (error) {
      // Try again on the next run.
      await prisma.subscription.update({
        where: { id: sub.id },
        data: { remindedPeriod: sub.remindedPeriod },
      });
      console.error("Could not send a renewal reminder", error);
    }
  }
  return sent;
}

const person = (user: {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
}) => ({
  id: user.id,
  name: `${user.firstName} ${user.lastName}`.trim(),
  email: user.email,
});

/** Sends the "your plan ends in 7 days" emails due now. Returns how many were sent. */
export async function sendPlanEndingEmails(
  now = new Date(),
  options: ReminderOptions = {},
): Promise<number> {
  const prisma = getPrisma();
  const due = await prisma.purchase.findMany({
    where: {
      item: { in: PAID_PLANS },
      endedAt: null,
      cancelledAt: null,
      endingRemindedAt: null,
      expiresAt: {
        gt: now,
        lte: new Date(now.getTime() + ENDING_DAYS * DAY_MS),
      },
      user: { ...onlyUser(options), deletionRequestedAt: null },
    },
    select: {
      id: true,
      item: true,
      expiresAt: true,
      userId: true,
      user: {
        select: { id: true, email: true, firstName: true, lastName: true },
      },
    },
  });
  let sent = 0;
  for (const purchase of due) {
    if (!isPaidPlan(purchase.item) || !purchase.expiresAt) continue;
    // Auto-renew is on: the plan doesn't end (the renewal reminder covers yearly plans).
    const renewing = await prisma.subscription.findFirst({
      where: {
        userId: purchase.userId,
        renews: true,
        status: { in: RENEWING_STATUSES },
      },
      select: { id: true },
    });
    if (renewing) continue;
    // A later plan takes over (bought again, or an upgrade): nothing ends for them.
    const later = await prisma.purchase.findFirst({
      where: {
        userId: purchase.userId,
        id: { not: purchase.id },
        item: { in: PAID_PLANS },
        endedAt: null,
        expiresAt: { gt: purchase.expiresAt },
      },
      select: { id: true },
    });
    if (later) continue;
    // Claim it first, so two runs at once send it only once.
    const claimed = await prisma.purchase.updateMany({
      where: { id: purchase.id, endingRemindedAt: null },
      data: { endingRemindedAt: now },
    });
    if (claimed.count === 0 || !canReceiveEmail(purchase.user.email)) continue;
    const plan = PLANS[purchase.item].name;
    try {
      await sendEmail(
        planEndingEmail(
          purchase.user.email,
          purchase.user.firstName,
          plan,
          purchase.expiresAt,
        ),
      );
      sent += 1;
      await recordActivity({
        action: "plan_ending_email_sent",
        target: person(purchase.user),
        detail: `${plan}: ends ${day(purchase.expiresAt)}`,
      });
    } catch (error) {
      // Try again on the next run.
      await prisma.purchase.update({
        where: { id: purchase.id },
        data: { endingRemindedAt: null },
      });
      console.error("Could not send a plan-ending email", error);
    }
  }
  return sent;
}
