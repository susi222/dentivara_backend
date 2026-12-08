import path from "node:path";
import { config } from "dotenv";
import { z } from "zod";

// backend/.env.local (local overrides) then backend/.env, whatever the working directory.
const root = path.resolve(import.meta.dirname, "..");
config({
  path: [path.join(root, ".env.local"), path.join(root, ".env")],
  quiet: true,
});

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  // Optional at import time so unit tests run without a database; getPrisma() requires it.
  DATABASE_URL: z.string().min(1).optional(),
});

export const env = schema.parse(process.env);
