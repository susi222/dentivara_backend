import { Router } from "express";
import { requireAuth, signedInUserId } from "../auth/require-auth.js";
import { getPlanSummary } from "../plans/queries.js";

export const planRouter = Router();

planRouter.use(requireAuth);

/**
 * GET /api/plan - the signed-in user's plan ("free" once a paid plan has ended), when it started
 * and ends, and everything they got, newest first.
 */
planRouter.get("/", async (_req, res) => {
  const summary = await getPlanSummary(signedInUserId(res));
  if (!summary) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  res.json(summary);
});
