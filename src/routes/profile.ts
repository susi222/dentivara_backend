import { waitUntil } from "@vercel/functions";
import { Router } from "express";
import { profileFields } from "../audit/details.js";
import { recordActivity } from "../audit/log.js";
import { z } from "zod";
import { requireAuth, signedInUserId } from "../auth/require-auth.js";
import { DUPLICATE_PHONE } from "../auth/phone.js";
import { Prisma } from "../generated/prisma/client.js";
import {
  PAID_PROFILE_FIELDS,
  clearsPaidFieldsOnly,
  onFreePlan,
  upgradeRequired,
} from "../plans/access.js";
import { getProfile, phoneTaken, updateProfile } from "../profile/queries.js";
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
 * | 409 { errors: { phone } } when another account uses that phone number
 */
profileRouter.patch("/", async (req, res) => {
  const parsed = profileUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  if (
    onFreePlan(res.locals.user!) &&
    Object.keys(parsed.data).some((key) => PAID_PROFILE_FIELDS.includes(key)) &&
    // Clearing what was entered on a paid plan is allowed; adding is not.
    !clearsPaidFieldsOnly(parsed.data)
  ) {
    upgradeRequired(
      res,
      "TOEFL, credential evaluation and documents are in the paid plans. Upgrade to track them.",
    );
    return;
  }
  const userId = signedInUserId(res);
  const taken = () =>
    res.status(409).json({ errors: { phone: [DUPLICATE_PHONE] } });
  if (parsed.data.phone && (await phoneTaken(parsed.data.phone, userId))) {
    taken();
    return;
  }
  try {
    const result = await updateProfile(userId, parsed.data);
    const fields = profileFields(parsed.data);
    if (fields.length > 0) {
      waitUntil(
        recordActivity({
          action: "profile_updated",
          req,
          actor: res.locals.user,
          detail: fields.join(", "),
        }),
      );
    }
    res.json(result);
  } catch (error) {
    // Two accounts saving the same number at the same moment: the unique index stops one.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      taken();
      return;
    }
    throw error;
  }
});
