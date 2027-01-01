import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { csvFilename, toCsv, usersCsv } from "../admin/csv.js";
import { userListQuery } from "../admin/list-options.js";
import {
  accountSummary,
  adminStats,
  deleteAccount,
  exportUsers,
  reactivateAccount,
  unlockAccount,
  resetPassword,
  suspendAccount,
  createAdmin,
  changeRole,
  deleteAdmin,
  getUser,
  listStaff,
  listUsers,
  userRole,
} from "../admin/queries.js";
import {
  allActivity,
  AUDIT_ACTIONS,
  listActivity,
  recordActivity,
  type AuditAction,
} from "../audit/log.js";
import {
  ADMIN_ROLES,
  requireAuth,
  requireRole,
  signedInUserId,
} from "../auth/require-auth.js";
import { ASSIGNABLE_ROLES, isPerson, ROLE_NAMES } from "../auth/roles.js";
import { CATALOG_ITEMS, catalogItem, isPaidPlan } from "../plans/catalog.js";
import { cancelPlan } from "../payments/cancel.js";
import { CheckoutError } from "../payments/common.js";
import { stopRenewals } from "../payments/renewals.js";
import { cancelDetail } from "./payments.js";
import {
  addPurchase,
  endPurchase,
  getPlanSummary,
  setPlanEnd,
} from "../plans/queries.js";
import { createAdminSchema, newPassword } from "../auth/validation.js";
import { DELETED_USER } from "../audit/privacy.js";
import { unsubscribeReport } from "../email/unsubscribe.js";

export const adminRouter = Router();

// Every admin route needs a signed-in admin or super admin.
adminRouter.use(requireAuth, requireRole(...ADMIN_ROLES));

/**
 * GET /api/admin/users?q=&state=&readiness=&inbde=&toefl=&applying=&joined=&sort=&page= -
 * applicants with their profile details (see admin/list-options.ts).
 */
adminRouter.get("/users", async (req, res) => {
  const parsed = userListQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  res.json(await listUsers(parsed.data));
});

/** GET /api/admin/stats - figures across all applicants for the top of the Users page. */
adminRouter.get("/stats", async (_req, res) => {
  res.json(await adminStats());
});

/**
 * GET /api/admin/unsubscribes - why people turned off the optional emails (super admins).
 * 200 { total, last30Days, reasons, latest }
 */
adminRouter.get(
  "/unsubscribes",
  requireRole("super_admin"),
  async (_req, res) => {
    res.json(await unsubscribeReport());
  },
);

/**
 * GET /api/admin/users/export?<the Users filters> - every matching applicant as a CSV file.
 * Admins and super admins; every download is logged in Activity (who, when, which filters).
 */
adminRouter.get("/users/export", async (req, res) => {
  const parsed = userListQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  const users = await exportUsers(parsed.data);
  await recordActivity({
    action: "users_exported",
    req,
    actor: res.locals.user,
    target: {
      name: `${users.length} ${users.length === 1 ? "user" : "users"}`,
    },
  });
  sendCsv(res, csvFilename("dentivara-users"), usersCsv(users));
});

/** GET /api/admin/users/:id - one applicant's profile and applications | 404. */
adminRouter.get("/users/:id", async (req, res) => {
  const id = String(req.params.id);
  const result = await getUser(id);
  if (!result) {
    // An applicant made admin since (an old link, an activity entry): super admins are told
    // where the account is now instead of "doesn't exist" (QA Super Admin SP-02).
    const role =
      res.locals.user?.role === "super_admin" ? await userRole(id) : null;
    const staffRole = role && !isPerson(role) ? role : undefined;
    res.status(404).json({ error: "User not found.", staffRole });
    return;
  }
  const { profile } = result.user;
  await recordActivity({
    action: "user_viewed",
    req,
    actor: res.locals.user,
    target: {
      id: result.user.id,
      name: [profile.firstName, profile.lastName].filter(Boolean).join(" "),
      email: profile.email,
    },
  });
  res.json({ ...result, plan: await getPlanSummary(result.user.id) });
});

/**
 * GET /api/admin/users/:id/activity?page= - everything by or about this account, newest first
 * (sign-ups, sign-ins, sign-outs, failed sign-ins, password changes, staff actions on it).
 * Admins can open an applicant's history only; a staff account's history (what that admin or
 * super admin did) is for super admins, like the full activity log. 404 otherwise.
 */
adminRouter.get("/users/:id/activity", async (req, res) => {
  const id = String(req.params.id);
  const role = await userRole(id);
  const allowed =
    isPerson(role) ||
    (role !== null && res.locals.user?.role === "super_admin");
  if (!allowed) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  const page = z.coerce
    .number()
    .int()
    .min(1)
    .max(10_000)
    .optional()
    .safeParse(req.query.page);
  if (!page.success) {
    res.status(400).json({ errors: { page: ["Use a page number."] } });
    return;
  }
  res.json(await listActivity({ page: page.data, userId: id }));
});

// ---- Admin accounts: super admins only.

/** GET /api/admin/staff - admin and super admin accounts. */
adminRouter.get("/staff", requireRole("super_admin"), async (_req, res) => {
  res.json({ staff: await listStaff() });
});

/**
 * POST /api/admin/staff { firstName, lastName, email, password } - adds an admin account.
 * 201 { admin } | 400 { errors } | 409 { errors: { email } }
 */
adminRouter.post("/staff", requireRole("super_admin"), async (req, res) => {
  const parsed = createAdminSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  const admin = await createAdmin(parsed.data);
  if (!admin) {
    res.status(409).json({
      errors: { email: ["An account with this email already exists."] },
    });
    return;
  }
  await recordActivity({
    action: "admin_added",
    req,
    actor: res.locals.user,
    target: {
      id: admin.id,
      name: `${admin.firstName} ${admin.lastName}`.trim(),
      email: admin.email,
    },
  });
  res.status(201).json({ admin });
});

/**
 * DELETE /api/admin/staff/:id - removes an admin account. Super admins (including yourself)
 * can't be removed here. 204 | 403 | 404
 */
adminRouter.delete(
  "/staff/:id",
  requireRole("super_admin"),
  async (req, res) => {
    const id = String(req.params.id);
    if (id === signedInUserId(res)) {
      res.status(403).json({ error: "You can't remove your own account." });
      return;
    }
    const role = await userRole(id);
    if (role !== "admin") {
      res.status(role === "super_admin" ? 403 : 404).json({
        error:
          role === "super_admin"
            ? "Super admins can't be removed here."
            : "Admin not found.",
      });
      return;
    }
    const removed = await deleteAdmin(id);
    await recordActivity({
      action: "admin_removed",
      req,
      actor: res.locals.user,
      target: {
        id: removed.id,
        name: `${removed.firstName} ${removed.lastName}`.trim(),
        email: removed.email,
      },
    });
    res.status(204).end();
  },
);

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Use a date like 2026-11-30." })
  .optional();

const activityQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  // Comma-separated actions, e.g. "admin_login,admin_login_failed".
  actions: z
    .string()
    .max(200)
    .optional()
    .transform((value) => (value ? value.split(",") : []))
    .pipe(z.array(z.enum(AUDIT_ACTIONS))),
  // Only what this admin did (their account id).
  actor: z.string().max(64).optional(),
  // Only staff, or only applicants.
  who: z.enum(["staff", "applicants"]).optional(),
  from: day,
  to: day,
});

function activityFilters(data: z.infer<typeof activityQuery>) {
  return {
    actions: data.actions as AuditAction[],
    actorId: data.actor,
    who: data.who,
    from: data.from,
    to: data.to,
  };
}

/**
 * GET /api/admin/activity?page=&actions=&actor=&from=&to= - the activity log, newest first.
 * Super admins only.
 */
adminRouter.get("/activity", requireRole("super_admin"), async (req, res) => {
  const parsed = activityQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  res.json(
    await listActivity({
      page: parsed.data.page,
      ...activityFilters(parsed.data),
    }),
  );
});

/** GET /api/admin/activity/export?actions=&actor=&from=&to= - the log as a CSV file. */
adminRouter.get(
  "/activity/export",
  requireRole("super_admin"),
  async (req, res) => {
    const parsed = activityQuery.safeParse(req.query);
    if (!parsed.success) {
      res
        .status(400)
        .json({ errors: z.flattenError(parsed.error).fieldErrors });
      return;
    }
    const entries = await allActivity(activityFilters(parsed.data));
    await recordActivity({
      action: "activity_exported",
      req,
      actor: res.locals.user,
      target: {
        name: `${entries.length} ${entries.length === 1 ? "entry" : "entries"}`,
      },
    });
    const csv = toCsv([
      [
        "When (UTC)",
        "Action",
        "Admin",
        "Admin email",
        "Admin role",
        "About",
        "About email",
        "Details",
        "IP address",
      ],
      ...entries.map((e) => [
        e.createdAt.toISOString(),
        e.action,
        e.actorName,
        e.actorEmail,
        e.actorRole,
        e.targetName,
        e.targetEmail,
        e.detail,
        e.ip,
      ]),
    ]);
    sendCsv(res, csvFilename("dentivara-activity"), csv);
  },
);

function sendCsv(res: Response, filename: string, csv: string) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");
  // The byte-order mark makes Excel read the file as UTF-8 (accents, en dashes).
  res.send(`\uFEFF${csv}`);
}

// ---- Account actions (applicants and admins): super admins only. A super admin's account,
// including your own, can't be suspended, reset or deleted here.

const ACCOUNT_ACTIONS: Record<string, AuditAction> = {
  suspend: "account_suspended",
  reactivate: "account_reactivated",
  unlock: "account_unlocked",
  password: "password_reset",
  delete: "account_deleted",
};

/** The account the request is about, or a 403/404 response (then null). */
async function accountFor(req: Request, res: Response) {
  const id = String(req.params.id);
  if (id === signedInUserId(res)) {
    res.status(403).json({ error: "Use My account for your own account." });
    return null;
  }
  const account = await accountSummary(id);
  if (!account) {
    res.status(404).json({ error: "Account not found." });
    return null;
  }
  if (account.role === "super_admin") {
    res
      .status(403)
      .json({ error: "A super admin's account can't be changed here." });
    return null;
  }
  return account;
}

async function logAccountAction(
  req: Request,
  res: Response,
  kind: keyof typeof ACCOUNT_ACTIONS,
  account: { id: string; firstName: string; lastName: string; email: string },
) {
  await recordActivity({
    action: ACCOUNT_ACTIONS[kind],
    req,
    actor: res.locals.user,
    target: {
      id: account.id,
      name: `${account.firstName} ${account.lastName}`.trim(),
      email: account.email,
    },
  });
}

/** POST /api/admin/accounts/:id/suspend - blocks sign-in and signs them out. 204 | 403 | 404 */
adminRouter.post(
  "/accounts/:id/suspend",
  requireRole("super_admin"),
  async (req, res) => {
    const account = await accountFor(req, res);
    if (!account) return;
    await suspendAccount(account.id);
    await logAccountAction(req, res, "suspend", account);
    res.status(204).end();
  },
);

/**
 * POST /api/admin/accounts/:id/unlock - lets an account locked by failed sign-ins use its
 * password again (and starts the failure count afresh). 204 | 403 | 404
 */
adminRouter.post(
  "/accounts/:id/unlock",
  requireRole("super_admin"),
  async (req, res) => {
    const account = await accountFor(req, res);
    if (!account) return;
    await unlockAccount(account.id);
    await logAccountAction(req, res, "unlock", account);
    res.status(204).end();
  },
);

/** POST /api/admin/accounts/:id/reactivate - lets them sign in again. 204 | 403 | 404 */
adminRouter.post(
  "/accounts/:id/reactivate",
  requireRole("super_admin"),
  async (req, res) => {
    const account = await accountFor(req, res);
    if (!account) return;
    await reactivateAccount(account.id);
    await logAccountAction(req, res, "reactivate", account);
    res.status(204).end();
  },
);

const roleBody = z
  .object({
    role: z.enum(ASSIGNABLE_ROLES, {
      error: "Choose user, admin, doctor instructor or general instructor.",
    }),
  })
  .strict();

/**
 * POST /api/admin/accounts/:id/role { role: "user" | "admin" | "doctor_instructor" |
 * "general_instructor" } - gives any account except a super admin's a new role. Their data is
 * kept and they are signed out, so the new role (and its pages) applies from their next
 * sign-in. 204 | 400 { errors } | 403 | 404 | 409 { error }
 */
adminRouter.post(
  "/accounts/:id/role",
  requireRole("super_admin"),
  async (req, res) => {
    const parsed = roleBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res
        .status(400)
        .json({ errors: z.flattenError(parsed.error).fieldErrors });
      return;
    }
    const account = await accountFor(req, res);
    if (!account) return;
    const { role } = parsed.data;
    const problem =
      account.role === role
        ? `This account already has the ${ROLE_NAMES[role]} role.`
        : account.suspendedAt
          ? "Reactivate this account first."
          : account.deletionRequestedAt
            ? "This account was closed by its owner, so its role can't be changed."
            : account.role === "user" && !account.emailVerifiedAt
              ? "This person hasn't confirmed their email yet, so their role can't be changed."
              : null;
    if (problem) {
      res.status(409).json({ error: problem });
      return;
    }
    await changeRole(account.id, role);
    await recordActivity({
      action: "role_changed",
      req,
      actor: res.locals.user,
      target: {
        id: account.id,
        name: `${account.firstName} ${account.lastName}`.trim(),
        email: account.email,
      },
      detail: `from ${ROLE_NAMES[account.role]} to ${ROLE_NAMES[role]}`,
    });
    res.status(204).end();
  },
);

// ---- Plans: a super admin gives an applicant a plan or a single service (an offline payment,
// or for testing) or ends a plan early. Online payments come later.

const purchaseBody = z
  .object({
    item: z.enum(CATALOG_ITEMS, { error: "Choose a plan or service." }),
  })
  .strict();

/** The applicant a plan change is for, or a 403/404/409 response (then null). */
async function planAccountFor(req: Request, res: Response) {
  const account = await accountFor(req, res);
  if (!account) return null;
  const problem =
    account.role !== "user"
      ? "Plans are for applicants only."
      : account.suspendedAt
        ? "Reactivate this account first."
        : account.deletionRequestedAt
          ? "This account was closed by its owner."
          : null;
  if (problem) {
    res.status(409).json({ error: problem });
    return null;
  }
  return account;
}

function planTarget(account: {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
}) {
  return {
    id: account.id,
    name: `${account.firstName} ${account.lastName}`.trim(),
    email: account.email,
  };
}

/**
 * POST /api/admin/accounts/:id/purchases { item } - gives an applicant a plan (starting today,
 * for its length) or a single service. 200 { plan summary } | 400 | 403 | 404 | 409
 */
adminRouter.post(
  "/accounts/:id/purchases",
  requireRole("super_admin"),
  async (req, res) => {
    const parsed = purchaseBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res
        .status(400)
        .json({ errors: z.flattenError(parsed.error).fieldErrors });
      return;
    }
    const account = await planAccountFor(req, res);
    if (!account) return;
    await addPurchase(account.id, parsed.data.item);
    await recordActivity({
      action: "plan_granted",
      req,
      actor: res.locals.user,
      target: planTarget(account),
      detail: catalogItem(parsed.data.item)?.name,
    });
    res.json(await getPlanSummary(account.id));
  },
);

/**
 * POST /api/admin/accounts/:id/purchases/:purchaseId/end - ends a running plan today.
 * 200 { plan summary } | 403 | 404 (no such running plan) | 409
 */
adminRouter.post(
  "/accounts/:id/purchases/:purchaseId/end",
  requireRole("super_admin"),
  async (req, res) => {
    const account = await planAccountFor(req, res);
    if (!account) return;
    const ended = await endPurchase(account.id, String(req.params.purchaseId));
    if (!ended) {
      res.status(404).json({ error: "This plan is not running." });
      return;
    }
    // Nothing more is charged for a plan that has ended.
    if (isPaidPlan(ended.item)) {
      try {
        await stopRenewals(account.id, { plan: ended.item });
      } catch (error) {
        console.error("Could not stop the ended plan's renewal", error);
      }
    }
    await recordActivity({
      action: "plan_ended",
      req,
      actor: res.locals.user,
      target: planTarget(account),
      detail: ended.name,
    });
    res.json(await getPlanSummary(account.id));
  },
);

const adminCancelBody = z
  .object({ expectedRefundCents: z.number().int().min(0) })
  .strict();

/**
 * POST /api/admin/accounts/:id/cancel-plan { expectedRefundCents } - cancels the applicant's
 * plan as they could themselves: renewal stops, the refund by the month goes back to their card,
 * and the plan runs to the end of the month it's in.
 * 200 { plan summary } | 400 | 403 | 404 | 409 (no plan, already cancelled, refund changed)
 */
adminRouter.post(
  "/accounts/:id/cancel-plan",
  requireRole("super_admin"),
  async (req, res) => {
    const parsed = adminCancelBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Confirm the refund amount shown." });
      return;
    }
    const account = await planAccountFor(req, res);
    if (!account) return;
    try {
      const result = await cancelPlan(account.id, {
        ...parsed.data,
        byAdmin: true,
      });
      await recordActivity({
        action:
          result.refundStatus === "failed" ? "refund_failed" : "plan_cancelled",
        req,
        actor: res.locals.user,
        target: planTarget(account),
        detail: cancelDetail(result),
      });
      res.json(await getPlanSummary(account.id));
    } catch (error) {
      if (error instanceof CheckoutError) {
        res
          .status(error.status)
          .json({ error: error.message, code: error.code });
        return;
      }
      throw error;
    }
  },
);

/** "YYYY-MM-DD", a real date. */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.")
  .refine(
    (day) => !Number.isNaN(Date.parse(`${day}T12:00:00.000Z`)),
    "Choose a date.",
  );
const planEndBody = z.object({ endsOn: isoDay }).strict();

/** "2027-12-21" in UTC, for comparing calendar days. */
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/**
 * POST /api/admin/accounts/:id/purchases/:purchaseId/end-date { endsOn: "YYYY-MM-DD" } - moves
 * a plan's end date (more time, less time, or back on after it ended). The date must be after
 * today and after the plan started, and at most 5 years ahead.
 * 200 { plan summary } | 400 { errors } | 403 | 404 (no such plan) | 409
 */
adminRouter.post(
  "/accounts/:id/purchases/:purchaseId/end-date",
  requireRole("super_admin"),
  async (req, res) => {
    const parsed = planEndBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res
        .status(400)
        .json({ errors: z.flattenError(parsed.error).fieldErrors });
      return;
    }
    const { endsOn } = parsed.data;
    const now = new Date();
    const latest = new Date(now);
    latest.setUTCFullYear(latest.getUTCFullYear() + 5);
    if (endsOn <= dayOf(now) || endsOn > dayOf(latest)) {
      res.status(400).json({
        errors: {
          endsOn: [
            "Choose a date after today and within 5 years. To stop a plan today, use End plan.",
          ],
        },
      });
      return;
    }
    const account = await planAccountFor(req, res);
    if (!account) return;
    const changed = await setPlanEnd(
      account.id,
      String(req.params.purchaseId),
      endsOn,
      now,
    );
    if (!changed) {
      res.status(404).json({ error: "This plan doesn't exist." });
      return;
    }
    await recordActivity({
      action: "plan_changed",
      req,
      actor: res.locals.user,
      target: planTarget(account),
      detail: `${changed.name}: ends ${endsOn}`,
    });
    res.json(await getPlanSummary(account.id));
  },
);

const passwordBody = z.object({ password: newPassword }).strict();

/**
 * POST /api/admin/accounts/:id/password { password } - sets a temporary password and signs
 * them out everywhere. 204 | 400 { errors } | 403 | 404
 */
adminRouter.post(
  "/accounts/:id/password",
  requireRole("super_admin"),
  async (req, res) => {
    const parsed = passwordBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res
        .status(400)
        .json({ errors: z.flattenError(parsed.error).fieldErrors });
      return;
    }
    const account = await accountFor(req, res);
    if (!account) return;
    await resetPassword(account.id, parsed.data.password);
    await logAccountAction(req, res, "password", account);
    res.status(204).end();
  },
);

/** DELETE /api/admin/accounts/:id - deletes the account and all its data. 204 | 403 | 404 */
adminRouter.delete(
  "/accounts/:id",
  requireRole("super_admin"),
  async (req, res) => {
    const account = await accountFor(req, res);
    if (!account) return;
    await deleteAccount(account);
    // An applicant's or instructor's name and email are erased from the log, this entry included.
    const erased = isPerson(account.role);
    await logAccountAction(
      req,
      res,
      "delete",
      erased
        ? { ...account, firstName: DELETED_USER, lastName: "", email: "" }
        : account,
    );
    res.status(204).end();
  },
);
