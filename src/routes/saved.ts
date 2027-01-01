import { waitUntil } from "@vercel/functions";
import { Router, type Request, type Response } from "express";
import { schoolName } from "../audit/details.js";
import { recordActivity } from "../audit/log.js";
import { requireAuth } from "../auth/require-auth.js";
import { freeSchoolSlugs, maskSchool, onFreePlan } from "../plans/access.js";
import { addOnFree, answerFreeAdd } from "../plans/free-list.js";
import {
  listSavedSchools,
  saveSchool,
  unsaveSchool,
} from "../saved/queries.js";

const SLUG = /^[a-z0-9-]{1,120}$/;
const NOT_FOUND = { error: "School not found." };

export const savedRouter = Router();

// Saved schools belong to the signed-in user; every endpoint requires a session.
savedRouter.use(requireAuth);

/** The signed-in user's id (set by requireAuth above). */
function userId(res: Response): string {
  const user = res.locals.user;
  if (!user) throw new Error("requireAuth must run before saved-school routes");
  return user.id;
}

/** Records a save or unsave, after the answer. */
function logSaved(
  req: Request,
  res: Response,
  action: "school_saved" | "school_unsaved",
  slug: string,
) {
  waitUntil(
    schoolName(slug).then((name) =>
      recordActivity({ action, req, actor: res.locals.user, detail: name }),
    ),
  );
}

/** GET /api/saved - the user's saved schools (card fields), most recently saved first. */
savedRouter.get("/", async (_req, res) => {
  const schools = await listSavedSchools(userId(res));
  // Free: schools saved before (or on a paid plan) keep only their name and place.
  if (onFreePlan(res.locals.user!)) {
    const open = await freeSchoolSlugs();
    const shown = schools.map((s) => maskSchool(s, open));
    res.json({ count: shown.length, schools: shown });
    return;
  }
  res.json({ count: schools.length, schools });
});

/**
 * PUT /api/saved/:slug - saves a school. Repeating it is harmless. 204 | 404 | 402 on the Free
 * plan for a school outside its 5, or past its 2 saved schools.
 */
savedRouter.put("/:slug", async (req, res) => {
  const { slug } = req.params;
  if (SLUG.test(slug) && onFreePlan(res.locals.user!)) {
    // Free: counted and added under a per-user lock, so simultaneous saves can't pass the limit.
    const added = await addOnFree("saved", userId(res), slug);
    if (!answerFreeAdd(res, "saved", added)) return;
  } else if (!SLUG.test(slug) || !(await saveSchool(userId(res), slug))) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  logSaved(req, res, "school_saved", slug);
  res.status(204).end();
});

/** DELETE /api/saved/:slug - removes a school from the saved list. Repeating it is harmless. */
savedRouter.delete("/:slug", async (req, res) => {
  const { slug } = req.params;
  if (!SLUG.test(slug)) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  await unsaveSchool(userId(res), slug);
  logSaved(req, res, "school_unsaved", slug);
  res.status(204).end();
});
