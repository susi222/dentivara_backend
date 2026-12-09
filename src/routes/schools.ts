import { Router } from "express";
import { requireAuth } from "../auth/require-auth.js";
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

  const [schools, states] = await Promise.all([
    listSchools(filters.data),
    listStates(),
  ]);
  res.json({ count: schools.length, schools, states });
});

/** GET /api/schools/:slug - full details for one dental school. */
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
  res.json({ school });
});
