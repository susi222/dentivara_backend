import { Router } from "express";
import { requireAuth } from "../auth/require-auth.js";
import {
  freeSchoolSlugs,
  LOCKED_SCHOOL,
  maskSchool,
  onFreePlan,
  upgradeRequired,
} from "../plans/access.js";
import {
  getSchoolBySlug,
  listSchools,
  listStates,
  schoolFiltersSchema,
} from "../schools/queries.js";

const NOT_FOUND = { error: "School not found." };

export const schoolsRouter = Router();

// Every school endpoint requires a signed-in user.
schoolsRouter.use(requireAuth);

/**
 * GET /api/schools?q=&state=&intl=yes&visa=yes|no
 * Lists dental schools from the database, optionally filtered by search text, state,
 * whether the school offers an International Dentist Program and whether it accepts
 * international applicants.
 */
schoolsRouter.get("/", async (req, res) => {
  const text = (name: string) => {
    const value = req.query[name];
    return typeof value === "string" && value ? value : undefined;
  };
  const filters = schoolFiltersSchema.safeParse({
    q: text("q"),
    state: text("state"),
    intl: text("intl"),
    visa: text("visa"),
  });
  if (!filters.success) {
    res.status(400).json({ error: "Invalid search parameters." });
    return;
  }

  const free = onFreePlan(res.locals.user!);
  const [schools, states, open] = await Promise.all([
    listSchools(filters.data),
    listStates(),
    free ? freeSchoolSlugs() : null,
  ]);
  // Free sees every school's name and place, and the details of its 5 open schools.
  const shown = open ? schools.map((s) => maskSchool(s, open)) : schools;
  res.json({ count: shown.length, schools: shown, states });
});

/**
 * GET /api/schools/:slug - full details for one dental school. On the Free plan, a school outside
 * its 5 answers 402 { error, code: "upgrade_required", school: { name and place } }.
 */
schoolsRouter.get("/:slug", async (req, res) => {
  const { slug } = req.params;
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) {
    res.status(404).json(NOT_FOUND);
    return;
  }

  const school = await getSchoolBySlug(slug);
  if (!school) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  if (
    onFreePlan(res.locals.user!) &&
    !(await freeSchoolSlugs()).has(school.slug)
  ) {
    const { name, university, city, state, programType } = school;
    upgradeRequired(res, LOCKED_SCHOOL, {
      school: { slug, name, university, city, state, programType },
    });
    return;
  }
  res.json({ school });
});
