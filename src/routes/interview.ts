import { waitUntil } from "@vercel/functions";
import { Router } from "express";
import { z } from "zod";
import { prepItemName } from "../audit/details.js";
import { recordActivity } from "../audit/log.js";
import { requireAuth, signedInUserId } from "../auth/require-auth.js";
import {
  getInterviewReadiness,
  setBenchCourse,
  setQuestionTypeReady,
} from "../interview/queries.js";
import { BENCH_COURSE_STATUSES, isPrepItem } from "../interview/types.js";
import {
  FREE_PREP_ITEMS,
  onFreePlan,
  upgradeRequired,
} from "../plans/access.js";

const PAID_PREP =
  "This part of Interview Prep is in the paid plans. Upgrade to use all of it.";

export const interviewRouter = Router();

interviewRouter.use(requireAuth);

const readyBody = z.object({ ready: z.boolean() }).strict();

/**
 * GET /api/interview-prep - the question types marked as ready and the interview readiness,
 * with the bench test checklist and its score under `bench`.
 */
interviewRouter.get("/", async (_req, res) => {
  res.json(await getInterviewReadiness(signedInUserId(res)));
});

const courseBody = z.object({ status: z.enum(BENCH_COURSE_STATUSES) }).strict();

const COURSE_WORDS = {
  not_done: "not done",
  in_progress: "in progress",
  done: "done",
} as const;

/**
 * PUT /api/interview-prep/bench-course { status: "not_done" | "in_progress" | "done" } - the
 * required bench test prep course. 200 readiness | 400 { errors }
 */
interviewRouter.put("/bench-course", async (req, res) => {
  const parsed = courseBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  if (onFreePlan(res.locals.user!)) {
    upgradeRequired(res, PAID_PREP);
    return;
  }
  const readiness = await setBenchCourse(
    signedInUserId(res),
    parsed.data.status,
  );
  waitUntil(
    recordActivity({
      action: "interview_prep_updated",
      req,
      actor: res.locals.user,
      detail: `Bench test prep course: ${COURSE_WORDS[parsed.data.status]}`,
    }),
  );
  res.json(readiness);
});

/**
 * PUT /api/interview-prep/:type { ready: boolean } - marks a question type or bench test item as
 * ready or not. 200 readiness | 400 { errors } | 404 unknown item
 */
interviewRouter.put("/:type", async (req, res) => {
  const { type } = req.params;
  if (!isPrepItem(type)) {
    res.status(404).json({ error: "Unknown question type." });
    return;
  }
  const parsed = readyBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  if (onFreePlan(res.locals.user!) && !FREE_PREP_ITEMS.includes(type)) {
    upgradeRequired(res, PAID_PREP);
    return;
  }
  const readiness = await setQuestionTypeReady(
    signedInUserId(res),
    type,
    parsed.data.ready,
  );
  waitUntil(
    recordActivity({
      action: "interview_prep_updated",
      req,
      actor: res.locals.user,
      detail: `${prepItemName(type)}: ${parsed.data.ready ? "marked ready" : "marked not ready"}`,
    }),
  );
  res.json(readiness);
});
