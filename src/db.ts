import { PrismaPg } from "@prisma/adapter-pg";
import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import { PrismaClient } from "./generated/prisma/client.js";
import { env } from "./env.js";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * Shared Prisma client, created on first use so modules can be imported (e.g. in unit tests)
 * without DATABASE_URL.
 *
 * Always cached: each PrismaClient owns its own connection pool, so creating one per call
 * leaks pools until Postgres refuses new connections. Storing it on globalThis also survives
 * module reloads in watch mode.
 */
export function getPrisma(): PrismaClient {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;
  if (!env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set. Copy backend/.env.example to backend/.env.local and set it.",
    );
  }
  // Small pool per server instance. On Vercel many instances run at once, each with its own
  // pool, and they all share the Supabase pooler's limited slots: pg's default of 10 each let
  // a burst of traffic use them all up (the site then returned 5xx until instances shut down).
  // Extra queries wait for a free connection instead, and idle ones are closed quickly.
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 15_000,
  });
  // On Vercel, release idle connections before a paused instance is frozen (otherwise its
  // connections stay open until it is shut down). Does nothing elsewhere.
  attachDatabasePool(pool);
  globalForPrisma.prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return globalForPrisma.prisma;
}
