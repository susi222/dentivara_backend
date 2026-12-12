import { config } from "dotenv";
import { defineConfig } from "prisma/config";

// A DATABASE_URL given by the caller (e.g. the e2e tests' "_test" database) always wins.
const explicitUrl = process.env["DATABASE_URL"];

// Load .env.local (local overrides), then .env as a fallback.
config({ path: [".env.local", ".env"], quiet: true });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Supabase: migrations need a direct/session connection (DIRECT_URL, port 5432); the app
    // itself uses the transaction pooler (DATABASE_URL, port 6543).
    url: explicitUrl ?? process.env["DIRECT_URL"] ?? process.env["DATABASE_URL"],
  },
});
