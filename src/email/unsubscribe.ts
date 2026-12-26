import { randomBytes } from "node:crypto";
import { env } from "../env.js";
import { getPrisma } from "../db.js";
import { sendEmail } from "./send.js";

/** Why someone unsubscribed (the choices on the unsubscribe page and on Profile). */
export const UNSUBSCRIBE_REASONS = [
  "too_many",
  "not_relevant",
  "not_asked",
  "done_applying",
  "other",
] as const;
export type UnsubscribeReason = (typeof UNSUBSCRIBE_REASONS)[number];

export const REASON_NAMES: Record<UnsubscribeReason, string> = {
  too_many: "Too many emails",
  not_relevant: "Not relevant to me",
  not_asked: "I didn't ask for these emails",
  done_applying: "I've finished applying",
  other: "Something else",
};

/** Where it was turned off: the email's link, the email app's button, or Profile. */
export type UnsubscribeSource = "email_link" | "one_click" | "profile";

/**
 * The secret in a user's unsubscribe links, made the first time it's needed. It never
 * changes, so links in older emails keep working.
 */
export async function emailToken(userId: string): Promise<string> {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { emailToken: true },
  });
  if (!user) throw new Error("No such user.");
  if (user.emailToken) return user.emailToken;
  // Only fills an empty one, so two emails sent at once end up with the same token.
  await prisma.user.updateMany({
    where: { id: userId, emailToken: null },
    data: { emailToken: randomBytes(24).toString("base64url") },
  });
  const saved = await prisma.user.findUnique({
    where: { id: userId },
    select: { emailToken: true },
  });
  return saved!.emailToken!;
}

/**
 * The unsubscribe page (the link in the email) and the address the email app's own
 * "Unsubscribe" button posts to (one click, no page).
 */
export function unsubscribeLinks(token: string) {
  const t = encodeURIComponent(token);
  return {
    page: `${env.APP_URL}/unsubscribe?t=${t}`,
    oneClick: `${env.APP_URL}/api/emails/unsubscribe?t=${t}`,
  };
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

/**
 * Sends one of the optional emails (tips and updates), only if the user has them on. Every
 * one ends with an unsubscribe link and carries the headers for the email app's own
 * Unsubscribe button. Returns whether it was sent.
 */
export async function sendMarketingEmail(
  userId: string,
  email: { subject: string; text: string; html: string },
): Promise<boolean> {
  const user = await getPrisma().user.findUnique({
    where: { id: userId },
    select: { email: true, marketingEmails: true, deletionRequestedAt: true },
  });
  if (!user?.marketingEmails || user.deletionRequestedAt) return false;
  const { page, oneClick } = unsubscribeLinks(await emailToken(userId));
  await sendEmail({
    to: user.email,
    subject: email.subject,
    text: `${email.text}\n\n--\nYou get these tips because you said yes to them on DentiVara.\nUnsubscribe: ${page}\n`,
    html: `${email.html}<hr style="border:none;border-top:1px solid #d3e1ec;margin:24px 0 12px"><p style="color:#4a6680;font-size:12px">You get these tips because you said yes to them on DentiVara. <a href="${escapeHtml(page)}" style="color:#0369a1">Unsubscribe</a></p>`,
    headers: {
      "List-Unsubscribe": `<${oneClick}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  });
  return true;
}

/**
 * Turns the optional emails off and records it (for the reason, asked next). Already off:
 * nothing changes, and the latest record is returned so a reason can still be saved.
 */
export async function unsubscribe(
  userId: string,
  source: UnsubscribeSource,
  now = new Date(),
): Promise<{ id: string; changed: boolean }> {
  const prisma = getPrisma();
  const switched = await prisma.user.updateMany({
    where: { id: userId, marketingEmails: true },
    data: { marketingEmails: false, marketingEmailsAt: now },
  });
  if (switched.count === 0) {
    const latest = await prisma.emailUnsubscribe.findFirst({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (latest) return { id: latest.id, changed: false };
  }
  const row = await prisma.emailUnsubscribe.create({
    data: { userId, source },
    select: { id: true },
  });
  return { id: row.id, changed: switched.count > 0 };
}

/** Saves why (on that user's own record only). Returns whether it was found. */
export async function saveUnsubscribeReason(
  userId: string,
  id: string,
  reason: UnsubscribeReason,
  note: string | null,
): Promise<boolean> {
  const saved = await getPrisma().emailUnsubscribe.updateMany({
    where: { id, userId },
    data: { reason, note: note?.trim().slice(0, 500) || null },
  });
  return saved.count > 0;
}

/** "p•••@example.com": shown on the unsubscribe page, so the link's owner is recognisable. */
export function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  return `${name!.slice(0, 1)}•••@${domain ?? ""}`;
}

/**
 * For super admins: how many unsubscribed (in all and in the last 30 days), how many gave each
 * reason, and the latest ones with their own words.
 */
export async function unsubscribeReport(now = new Date()) {
  const prisma = getPrisma();
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const [total, last30Days, groups, latest] = await Promise.all([
    prisma.emailUnsubscribe.count(),
    prisma.emailUnsubscribe.count({ where: { createdAt: { gte: since } } }),
    prisma.emailUnsubscribe.groupBy({ by: ["reason"], _count: { _all: true } }),
    prisma.emailUnsubscribe.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        createdAt: true,
        source: true,
        reason: true,
        note: true,
        user: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
  ]);
  const reasons = Object.fromEntries(
    [...UNSUBSCRIBE_REASONS, "none"].map((r) => [r, 0]),
  ) as Record<UnsubscribeReason | "none", number>;
  for (const g of groups) {
    const key = (g.reason ?? "none") as UnsubscribeReason | "none";
    if (key in reasons) reasons[key] += g._count._all;
  }
  return {
    total,
    last30Days,
    reasons,
    latest: latest.map(({ user, ...row }) => ({
      ...row,
      user: user
        ? { id: user.id, name: `${user.firstName} ${user.lastName}`.trim() }
        : null,
    })),
  };
}
