import { waitUntil } from "@vercel/functions";
import { Router, type Request, type Response } from "express";
import { schoolName } from "../audit/details.js";
import { recordActivity } from "../audit/log.js";
import { requireAuth } from "../auth/require-auth.js";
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
  res.json({ count: schools.length, schools });
});

/** PUT /api/saved/:slug - saves a school. Repeating it is harmless. */
savedRouter.put("/:slug", async (req, res) => {
  const { slug } = req.params;
  if (!SLUG.test(slug) || !(await saveSchool(userId(res), slug))) {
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
