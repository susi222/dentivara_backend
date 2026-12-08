import cookieParser from "cookie-parser";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { accountRouter } from "./routes/account";
import { adminRouter } from "./routes/admin";
import { applicationsRouter, readinessRouter } from "./routes/applications";
import { authRouter } from "./routes/auth";
import { interviewRouter } from "./routes/interview";
import { profileRouter } from "./routes/profile";
import { savedRouter } from "./routes/saved";
import { schoolsRouter } from "./routes/schools";

/**
 * The DentiVara REST API. Built by a function (not at import) so tests can create an app
 * without opening a port.
 */
export function createApp() {
  const app = express();
  app.disable("x-powered-by");

  // Only JSON bodies are accepted; with the SameSite=Lax session cookie this also blocks
  // cross-site form posts.
  app.use(express.json({ limit: "10kb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/schools", schoolsRouter);
  app.use("/api/saved", savedRouter);
  app.use("/api/profile", profileRouter);
  app.use("/api/applications", applicationsRouter);
  app.use("/api/readiness", readinessRouter);
  app.use("/api/interview-prep", interviewRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/account", accountRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found." });
  });
  app.use(errorHandler);
  return app;
}

/** Malformed JSON is the client's fault (400); anything else is logged and hidden (500). */
function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  // Express recognises error handlers by their four parameters.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
) {
  if (
    error instanceof SyntaxError &&
    (error as { type?: string }).type === "entity.parse.failed"
  ) {
    res.status(400).json({ error: "Request body must be valid JSON." });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "Something went wrong. Please try again." });
}
