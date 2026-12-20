/**
 * Loads prisma/data/dental_schools.csv (the master data file) into the DentalSchool table.
 * Run with `npm run pipeline:load` (or `npm run db:seed`).
 *
 * Repeatable: the CSV is validated first and nothing is written if any row is invalid. Then, in
 * one transaction, schools are added or updated by slug and schools no longer in the CSV are
 * removed, so the table always matches the CSV. Users and sessions are never touched.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { parseSchoolsCsv, type SchoolRecord } from "../src/schools/dataset.js";

config({ path: [".env.local", ".env"], quiet: true });

const CSV_PATH = path.join(
  process.cwd(),
  "prisma",
  "data",
  "dental_schools.csv",
);

/** Fields compared to decide whether an existing school changed. */
const FIELDS = [
  "name",
  "university",
  "city",
  "state",
  "programType",
  "programDuration",
  "tuitionFees",
  "applicationDeadline",
  "admissionRequirements",
  "officialWebsite",
  "internationalDentistProgram",
  "zipCode",
  "address",
  "programName",
  "boardExam",
  "toeflMinimum",
  "lettersOfRecommendation",
  "credentialEvaluation",
  "whoCanApply",
  "otherRequirements",
  "acceptsInternational",
  "deadlineDate",
  "officialProgramPage",
  "howChecked",
  "lastChecked",
  "classStart",
  "abbreviations",
] as const satisfies readonly (keyof SchoolRecord)[];

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString)
    throw new Error("DATABASE_URL is not set (see .env.example).");

  // Validate the whole file before touching the database.
  const schools = parseSchoolsCsv(readFileSync(CSV_PATH, "utf8"));
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });

  try {
    const existing = new Map(
      (await prisma.dentalSchool.findMany()).map((row) => [row.slug, row]),
    );
    const added = schools.filter((s) => !existing.has(s.slug));
    const changed = schools.filter((s) => {
      const old = existing.get(s.slug);
      return old && FIELDS.some((f) => old[f] !== s[f]);
    });
    const slugs = new Set(schools.map((s) => s.slug));
    const removed = [...existing.keys()].filter((slug) => !slugs.has(slug));

    // Interactive transaction with a long timeout: over the Supabase pooler, 45 upserts can
    // take longer than Prisma's default 5 s limit.
    await prisma.$transaction(
      async (tx) => {
        if (removed.length > 0) {
          await tx.dentalSchool.deleteMany({ where: { slug: { in: removed } } });
        }
        for (const school of [...added, ...changed]) {
          await tx.dentalSchool.upsert({
            where: { slug: school.slug },
            create: school,
            update: school,
          });
        }
      },
      { timeout: 120000, maxWait: 30000 },
    );

    const total = await prisma.dentalSchool.count();
    console.log(
      `Loaded ${CSV_PATH}: ${added.length} added, ${changed.length} updated, ${removed.length} removed, ` +
        `${schools.length - added.length - changed.length} unchanged. Table now has ${total} schools.`,
    );
    for (const s of added) console.log(`  + ${s.name}`);
    for (const s of changed) console.log(`  ~ ${s.name}`);
    for (const slug of removed) console.log(`  - ${slug}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
