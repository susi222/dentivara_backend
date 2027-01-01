import { waitUntil } from "@vercel/functions";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  addApplication,
  applicationUpdateSchema,
  listApplications,
  readinessForSchool,
  removeApplication,
  updateApplication,
} from "../applications/queries.js";
import { addOnFree, answerFreeAdd } from "../plans/free-list.js";
import {
  freeSchoolSlugs,
  LOCKED_SCHOOL,
  maskSchool,
  onFreePlan,
  upgradeRequired,
} from "../plans/access.js";
import { applicationChanges, schoolName } from "../audit/details.js";
import { recordActivity, type AuditAction } from "../audit/log.js";
import { requireAuth, signedInUserId } from "../auth/require-auth.js";

const SLUG = /^[a-z0-9-]{1,120}$/;
const NOT_FOUND = { error: "School not found." };

/** Records what the user did to an application, after the answer (it never slows it down). */
function logApplication(
  req: Request,
  res: Response,
  action: AuditAction,
  slug: string,
  changes?: string,
) {
  waitUntil(
    schoolName(slug).then((name) =>
      recordActivity({
        action,
        req,
        actor: res.locals.user,
        detail: changes ? `${name}: ${changes}` : name,
      }),
    ),
  );
}

export const applicationsRouter = Router();
applicationsRouter.use(requireAuth);

/** GET /api/applications - the user's applications, each with its readiness status. */
applicationsRouter.get("/", async (_req, res) => {
  const applications = await listApplications(signedInUserId(res));
  // Free: schools tracked before (or on a paid plan) keep only their name and place.
  if (onFreePlan(res.locals.user!)) {
    const open = await freeSchoolSlugs();
    const shown = applications.map((a) => ({
      ...a,
      school: maskSchool(a.school, open),
    }));
    res.json({ count: shown.length, applications: shown });
    return;
  }
  res.json({ count: applications.length, applications });
});

/**
 * PUT /api/applications/:slug - adds a school to the user's applications. Repeating it is
 * harmless. 204 | 404 | 402 on the Free plan for a school outside its 5, or past 2 schools.
 */
applicationsRouter.put("/:slug", async (req, res) => {
  const { slug } = req.params;
  if (SLUG.test(slug) && onFreePlan(res.locals.user!)) {
    // Free: counted and added under a per-user lock, so simultaneous adds can't pass the limit.
    const added = await addOnFree("tracked", signedInUserId(res), slug);
    if (!answerFreeAdd(res, "tracked", added)) return;
  } else if (
    !SLUG.test(slug) ||
    !(await addApplication(signedInUserId(res), slug))
  ) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  logApplication(req, res, "application_added", slug);
  res.status(204).end();
});

/**
 * PATCH /api/applications/:slug - ticks application steps or records the decision.
 * 204 | 400 { errors } | 404 when the school is not in the user's applications.
 */
applicationsRouter.patch("/:slug", async (req, res) => {
  const { slug } = req.params;
  const parsed = applicationUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  if (
    !SLUG.test(slug) ||
    !(await updateApplication(signedInUserId(res), slug, parsed.data))
  ) {
    res.status(404).json({ error: "This school is not in your applications." });
    return;
  }
  const changes = applicationChanges(parsed.data);
  if (changes) {
    logApplication(req, res, "application_updated", slug, changes);
  }
  res.status(204).end();
});

/** DELETE /api/applications/:slug - removes a school from the user's applications. */
applicationsRouter.delete("/:slug", async (req, res) => {
  const { slug } = req.params;
  if (!SLUG.test(slug)) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  await removeApplication(signedInUserId(res), slug);
  logApplication(req, res, "application_removed", slug);
  res.status(204).end();
});

export const readinessRouter = Router();
readinessRouter.use(requireAuth);

/** GET /api/readiness/:slug - readiness for one school and the user's application, if any. */
readinessRouter.get("/:slug", async (req, res) => {
  const { slug } = req.params;
  if (
    SLUG.test(slug) &&
    onFreePlan(res.locals.user!) &&
    !(await freeSchoolSlugs()).has(slug)
  ) {
    upgradeRequired(res, LOCKED_SCHOOL);
    return;
  }
  const result = SLUG.test(slug)
    ? await readinessForSchool(signedInUserId(res), slug)
    : null;
  if (!result) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.json(result);
});
