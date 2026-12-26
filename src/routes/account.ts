import { Router } from "express";
import { z } from "zod";
import { exportMyData } from "../account/queries.js";
import { requestDeletion } from "../account/deletion.js";
import { recordActivity } from "../audit/log.js";
import { verifyPassword } from "../auth/password.js";
import { requireAuth, signedInUserId } from "../auth/require-auth.js";
import { endSession } from "../auth/session.js";
import {
  saveUnsubscribeReason,
  unsubscribe,
  UNSUBSCRIBE_REASONS,
} from "../email/unsubscribe.js";
import { getPrisma } from "../db.js";
import { TERMS_VERSION } from "../legal/terms.js";

/**
 * The signed-in applicant's own account: download their data, agree to updated terms, choose
 * the optional emails, or delete the account.
 */
export const accountRouter = Router();

accountRouter.use(requireAuth);

const STAFF_ONLY =
  "Admin accounts can't be deleted here. Ask a super admin to remove it.";

/**
 * GET /api/account/emails - the optional emails choice (tips and updates). Account and payment
 * emails are always sent. 200 { marketingEmails } | 401 | 404
 */
accountRouter.get("/emails", async (_req, res) => {
  const user = await getPrisma().user.findUnique({
    where: { id: signedInUserId(res) },
    select: { marketingEmails: true },
  });
  if (!user) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  res.json(user);
});

const emailsBody = z.object({ marketingEmails: z.boolean() }).strict();

/**
 * PUT /api/account/emails { marketingEmails } - switches the optional emails on or off. Off
 * also records it, so the reason asked next can be saved.
 * 200 { marketingEmails, unsubscribeId? } | 400 | 401
 */
accountRouter.put("/emails", async (req, res) => {
  const parsed = emailsBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res
      .status(400)
      .json({ error: "Say whether to send them (true or false)." });
    return;
  }
  const { marketingEmails } = parsed.data;
  const userId = signedInUserId(res);
  let unsubscribeId: string | undefined;
  if (marketingEmails) {
    await getPrisma().user.update({
      where: { id: userId },
      data: { marketingEmails, marketingEmailsAt: new Date() },
    });
  } else {
    unsubscribeId = (await unsubscribe(userId, "profile")).id;
  }
  await recordActivity({
    action: "email_preference_changed",
    req,
    actor: res.locals.user,
    detail: marketingEmails ? "Tips and updates on" : "Tips and updates off",
  });
  res.json({ marketingEmails, unsubscribeId });
});

const reasonBody = z
  .object({
    unsubscribeId: z.string().min(1).max(40),
    reason: z.enum(UNSUBSCRIBE_REASONS),
    note: z.string().max(500).optional(),
  })
  .strict();

/**
 * POST /api/account/emails/reason { unsubscribeId, reason, note? } - why they turned the
 * emails off (optional). 200 { saved: true } | 400 | 401 | 404
 */
accountRouter.post("/emails/reason", async (req, res) => {
  const parsed = reasonBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Pick a reason (and keep the note short)." });
    return;
  }
  const { unsubscribeId, reason, note } = parsed.data;
  const saved = await saveUnsubscribeReason(
    signedInUserId(res),
    unsubscribeId,
    reason,
    note ?? null,
  );
  if (!saved) {
    res.status(404).json({ error: "That wasn't found." });
    return;
  }
  res.json({ saved: true });
});

/**
 * GET /api/account/export - everything stored about the signed-in user, as a JSON download.
 * 200 | 401 | 404
 */
accountRouter.get("/export", async (req, res) => {
  const data = await exportMyData(signedInUserId(res));
  if (!data) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  await recordActivity({
    action: "data_exported",
    req,
    actor: res.locals.user,
  });
  const day = data.exportedAt.slice(0, 10);
  res.setHeader("Cache-Control", "no-store");
  res.attachment(`dentivara-my-data-${day}.json`);
  res.type("application/json").send(JSON.stringify(data, null, 2));
});

const acceptBody = z.object({
  accept: z.literal(true, {
    error: "Please agree to the updated Terms of Service to continue.",
  }),
});

/**
 * POST /api/account/terms { accept: true } - the applicant agrees to the current version of
 * the Terms of Service and Privacy Policy (asked again after an important change).
 * 200 { user } | 400 { errors }
 */
accountRouter.post("/terms", async (req, res) => {
  const parsed = acceptBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  const user = res.locals.user!;
  if (user.role === "user") {
    await getPrisma().user.update({
      where: { id: user.id },
      data: { termsAcceptedAt: new Date(), termsVersion: TERMS_VERSION },
    });
    await recordActivity({ action: "terms_accepted", req, actor: user });
  }
  res.json({ user: { ...user, termsUpToDate: true } });
});

const deleteBody = z.object({
  password: z
    .string({ error: "Enter your password." })
    .min(1, { error: "Enter your password." }),
});

/**
 * DELETE /api/account { password } - the applicant deletes their own account, after confirming
 * their password. The account is closed and they are signed out everywhere at once; it and all
 * its data are deleted permanently on `deleteOn` unless they sign in again before then
 * (src/account/deletion.ts). 200 { deleteOn } | 400 { errors } | 403 (staff)
 */
accountRouter.delete("/", async (req, res) => {
  const user = res.locals.user;
  if (!user || user.role !== "user") {
    res.status(403).json({ error: STAFF_ONLY });
    return;
  }
  const parsed = deleteBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  const id = signedInUserId(res);
  const row = await getPrisma().user.findUnique({
    where: { id },
    select: { passwordHash: true },
  });
  if (!row || !(await verifyPassword(parsed.data.password, row.passwordHash))) {
    res.status(400).json({ errors: { password: ["Your password is wrong."] } });
    return;
  }
  const deleteOn = await requestDeletion(id);
  // Their name and email are removed from the log when the account is deleted for good.
  await recordActivity({ action: "account_closed", req, actor: user });
  await endSession(req, res);
  res.json({ deleteOn: deleteOn.toISOString() });
});
