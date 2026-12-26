import { Router, type Request } from "express";
import { z } from "zod";
import { recordActivity } from "../audit/log.js";
import { getPrisma } from "../db.js";
import {
  maskEmail,
  saveUnsubscribeReason,
  unsubscribe,
  UNSUBSCRIBE_REASONS,
} from "../email/unsubscribe.js";

/**
 * The unsubscribe link in the optional emails (tips and updates). No sign-in: the secret
 * token in the link says whose emails they are.
 */
export const emailsRouter = Router();

const NOT_VALID =
  "This unsubscribe link isn't valid. You can turn these emails off on your Profile.";

const tokenSchema = z.string().min(20).max(100);

/** The token from the JSON body (the page) or the address (the email app's button). */
function tokenOf(req: Request): string | null {
  const body = req.body as { t?: unknown } | undefined;
  const parsed = tokenSchema.safeParse(body?.t ?? req.query.t);
  return parsed.success ? parsed.data : null;
}

async function userFor(token: string | null) {
  if (!token) return null;
  return getPrisma().user.findUnique({
    where: { emailToken: token },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      marketingEmails: true,
    },
  });
}

const person = (user: NonNullable<Awaited<ReturnType<typeof userFor>>>) => ({
  id: user.id,
  name: `${user.firstName} ${user.lastName}`.trim(),
  email: user.email,
  role: user.role,
});

/**
 * GET /api/emails/unsubscribe?t=… - whose link it is (email partly hidden) and whether the
 * emails are on. 200 { email, subscribed } | 404
 */
emailsRouter.get("/unsubscribe", async (req, res) => {
  const user = await userFor(tokenOf(req));
  if (!user) {
    res.status(404).json({ error: NOT_VALID });
    return;
  }
  res.json({ email: maskEmail(user.email), subscribed: user.marketingEmails });
});

/**
 * POST /api/emails/unsubscribe { t } - the button on the unsubscribe page. Also
 * POST /api/emails/unsubscribe?t=… from the email app's own Unsubscribe button (one click).
 * 200 { unsubscribeId } | 404
 */
emailsRouter.post("/unsubscribe", async (req, res) => {
  const fromPage =
    typeof (req.body as { t?: unknown } | undefined)?.t === "string";
  const user = await userFor(tokenOf(req));
  if (!user) {
    res.status(404).json({ error: NOT_VALID });
    return;
  }
  const source = fromPage ? "email_link" : "one_click";
  const result = await unsubscribe(user.id, source);
  if (result.changed) {
    await recordActivity({
      action: "email_preference_changed",
      req,
      actor: person(user),
      detail:
        source === "email_link"
          ? "Unsubscribed with the email's link"
          : "Unsubscribed with the email app's button",
    });
  }
  res.json({ unsubscribeId: result.id });
});

const reasonBody = z
  .object({
    t: tokenSchema,
    unsubscribeId: z.string().min(1).max(40),
    reason: z.enum(UNSUBSCRIBE_REASONS),
    note: z.string().max(500).optional(),
  })
  .strict();

/**
 * POST /api/emails/unsubscribe/reason { t, unsubscribeId, reason, note? } - why (optional,
 * asked after unsubscribing). 200 { saved: true } | 400 | 404
 */
emailsRouter.post("/unsubscribe/reason", async (req, res) => {
  const parsed = reasonBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Pick a reason (and keep the note short)." });
    return;
  }
  const user = await userFor(parsed.data.t);
  const { unsubscribeId, reason, note } = parsed.data;
  if (
    !user ||
    !(await saveUnsubscribeReason(user.id, unsubscribeId, reason, note ?? null))
  ) {
    res.status(404).json({ error: NOT_VALID });
    return;
  }
  res.json({ saved: true });
});

/**
 * POST /api/emails/resubscribe { t } - "Changed your mind?" on the unsubscribe page.
 * 200 { subscribed: true } | 404
 */
emailsRouter.post("/resubscribe", async (req, res) => {
  const user = await userFor(tokenOf(req));
  if (!user) {
    res.status(404).json({ error: NOT_VALID });
    return;
  }
  if (!user.marketingEmails) {
    await getPrisma().user.update({
      where: { id: user.id },
      data: { marketingEmails: true, marketingEmailsAt: new Date() },
    });
    await recordActivity({
      action: "email_preference_changed",
      req,
      actor: person(user),
      detail: "Subscribed again from the unsubscribe page",
    });
  }
  res.json({ subscribed: true });
});
