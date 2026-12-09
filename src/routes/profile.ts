import { Router } from "express";
import { z } from "zod";
import { requireAuth, signedInUserId } from "../auth/require-auth.js";
import { getProfile, updateProfile } from "../profile/queries.js";
import { profileUpdateSchema } from "../profile/schema.js";

export const profileRouter = Router();

profileRouter.use(requireAuth);

/** GET /api/profile - the signed-in user's profile and overall preparation readiness. */
profileRouter.get("/", async (_req, res) => {
  const result = await getProfile(signedInUserId(res));
  if (!result) {
    res.status(404).json({ error: "Profile not found." });
    return;
  }
  res.json(result);
});

/**
 * PATCH /api/profile - updates the fields sent (see profileUpdateSchema).
 * 200 { profile, readiness } | 400 { errors: { field: [message] } }
 */
profileRouter.patch("/", async (req, res) => {
  const parsed = profileUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  res.json(await updateProfile(signedInUserId(res), parsed.data));
});
