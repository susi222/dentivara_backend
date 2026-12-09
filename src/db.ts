import { PrismaPg } from "@prisma/adapter-pg";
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
  globalForPrisma.prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
  });
  return globalForPrisma.prisma;
}
