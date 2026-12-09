/**
 * Gets the end-to-end test database ready before the browser tests start
 * (frontend/playwright.config.ts runs this):
 *
 *   1. refuses to run unless DATABASE_URL points at a database whose name ends in "_test",
 *      so the tests can never touch the real database;
 *   2. brings its tables up to date (prisma migrate deploy);
 *   3. loads the dental schools if they aren't there;
 *   4. deletes every account (and its saved schools, applications, sessions) and the activity
 *      log, so each test run starts clean.
 */
import { execSync } from "node:child_process";
import { getPrisma } from "../db.js";

function databaseName(url: string | undefined): string {
  try {
    return new URL(url ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
}

async function main() {
  const name = databaseName(process.env.DATABASE_URL);
  if (!name.endsWith("_test")) {
    console.error(
      `Refusing to prepare "${name || "(no DATABASE_URL)"}": the test database's name must end in "_test".`,
    );
    process.exit(1);
  }

  const run = (command: string) =>
    execSync(command, { stdio: "inherit", env: process.env });
  run("npx prisma migrate deploy");

  const prisma = getPrisma();
  if ((await prisma.dentalSchool.count()) === 0) run("npx prisma db seed");

  const [, , , , users] = await prisma.$transaction([
    prisma.session.deleteMany(),
    prisma.savedSchool.deleteMany(),
    prisma.appliedSchool.deleteMany(),
    prisma.interviewPrepProgress.deleteMany(),
    prisma.user.deleteMany(),
    prisma.auditLog.deleteMany(),
  ]);
  console.log(
    `Test database "${name}" ready: ${await prisma.dentalSchool.count()} schools, ${users.count} old test accounts removed.`,
  );
  await prisma.$disconnect();
}

void main();
