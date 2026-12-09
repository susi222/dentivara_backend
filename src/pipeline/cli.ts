/**
 * School data pipeline: watching the official program pages.
 * (Loading the data is `npm run pipeline:load`, which runs prisma/seed.ts.)
 *
 *   npm run pipeline:check            Re-read every official program page and flag what changed.
 *                                     Follows robots.txt and Crawl-delay, and never reads schools
 *                                     whose terms forbid automated tools (restricted.ts)
 *   npm run pipeline:review           List the pages waiting for a person to re-check them
 *   npm run pipeline:ack -- <url|all> Mark pages as reviewed after the CSV has been updated
 */
import { getPrisma } from "../db.js";
import { programPageUrls } from "../schools/dataset.js";
import { decide, readPage, USER_AGENT } from "./check.js";
import { NO_AUTOMATED_ACCESS } from "./restricted.js";
import {
  delayMs,
  fetchRobots,
  isAllowed,
  MAX_DELAY_MS,
  type RobotsRules,
} from "./robots.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function check() {
  const prisma = getPrisma();
  const schools = await prisma.dentalSchool.findMany({
    select: { slug: true, name: true, officialProgramPage: true },
    orderBy: { name: "asc" },
  });
  const pages = schools.flatMap((s) =>
    programPageUrls(s.officialProgramPage).map((url) => ({
      url,
      slug: s.slug,
      name: s.name,
    })),
  );
  if (pages.length === 0) {
    console.log(
      "No official program pages in the database. Run `npm run pipeline:load` first.",
    );
    return;
  }
  console.log(
    `Checking ${pages.length} official pages for ${schools.length} schools. Following each site's ` +
      `robots.txt and requested delay (at least 1 second between requests to the same site)...`,
  );

  const now = new Date();
  const counts = {
    BASELINE: 0,
    UNCHANGED: 0,
    CHANGED: 0,
    BLOCKED: 0,
    SKIPPED: 0,
  };
  const robots = new Map<string, RobotsRules | "unreachable">();
  const lastRequest = new Map<string, number>();

  /** Waits until this site's delay has passed since our last request to it. */
  async function politeWait(origin: string, rules: RobotsRules | null) {
    const wait = rules ? delayMs(rules) : 1000;
    const since = Date.now() - (lastRequest.get(origin) ?? 0);
    if (since < wait) await sleep(wait - since);
    lastRequest.set(origin, Date.now());
  }

  for (const page of pages) {
    const previous = await prisma.sourceCheck.findUnique({
      where: { url: page.url },
    });

    // Not read at all: the school's terms forbid automated tools, or robots.txt says no.
    const origin = new URL(page.url).origin;
    let skip: string | null = NO_AUTOMATED_ACCESS[page.slug] ?? null;
    if (!skip) {
      if (!robots.has(origin)) {
        await politeWait(origin, null);
        const fetched = await fetchRobots(origin, USER_AGENT);
        robots.set(origin, fetched);
        if (
          fetched !== "unreachable" &&
          (fetched.crawlDelay ?? 0) * 1000 > MAX_DELAY_MS
        )
          console.log(
            `  Note: ${origin} asks for ${fetched.crawlDelay} s between requests; waiting 60 s.`,
          );
      }
      const rules = robots.get(origin)!;
      if (rules === "unreachable")
        skip =
          "Its robots.txt could not be read, so the page was not read automatically";
      else if (!isAllowed(rules, page.url))
        skip = "Its robots.txt asks automated tools not to read this page";
    }
    if (skip) {
      counts.SKIPPED += 1;
      const fields = {
        schoolSlug: page.slug,
        status: "SKIPPED",
        needsReview: true,
        contentHash: previous?.contentHash ?? null,
        note: `${skip} - check it by hand in a browser`,
        lastCheckedAt: now,
        lastChangedAt: previous?.lastChangedAt ?? null,
      };
      await prisma.sourceCheck.upsert({
        where: { url: page.url },
        create: { url: page.url, ...fields },
        update: fields,
      });
      console.log(`  SKIPPED   ${page.name}: ${skip}`);
      continue;
    }

    const rules = robots.get(origin) as RobotsRules;
    await politeWait(origin, rules);
    const reading = await readPage(page.url);
    const d = decide(reading, previous, now);
    counts[d.status] += 1;
    const fields = {
      schoolSlug: page.slug,
      status: d.status,
      needsReview: d.needsReview,
      contentHash: d.contentHash,
      note:
        d.status === "CHANGED"
          ? "Page content changed since the last check - re-check it"
          : reading.note,
      lastCheckedAt: now,
      lastChangedAt: d.lastChangedAt,
    };
    await prisma.sourceCheck.upsert({
      where: { url: page.url },
      create: { url: page.url, ...fields },
      update: fields,
    });
    if (d.status === "CHANGED" || d.status === "BLOCKED")
      console.log(`  ${d.status.padEnd(9)} ${page.name}: ${page.url}`);
  }
  console.log(
    `\nDone: ${counts.UNCHANGED} unchanged, ${counts.CHANGED} changed, ${counts.BASELINE} checked for the first time, ` +
      `${counts.BLOCKED} could not be read automatically, ${counts.SKIPPED} skipped (school rules or robots.txt; check by hand).`,
  );
  await review();
}

async function review() {
  const items = await getPrisma().sourceCheck.findMany({
    where: { needsReview: true },
    orderBy: [{ status: "asc" }, { schoolSlug: "asc" }],
  });
  if (items.length === 0) {
    console.log("Nothing needs review.");
    return;
  }
  console.log(`\n${items.length} pages need a person to look at them:`);
  for (const item of items)
    console.log(
      `  [${item.status}] ${item.schoolSlug}\n      ${item.url}\n      ${item.note}`,
    );
  console.log(
    "\nOpen each page, update prisma/data/dental_schools.csv if anything changed, run `npm run pipeline:load`, " +
      "then `npm run pipeline:ack -- <url>` (or `all`).",
  );
}

async function ack(args: string[]) {
  if (args.length === 0)
    throw new Error("Give the page URL(s) to mark as reviewed, or `all`.");
  const where = args.includes("all")
    ? { needsReview: true }
    : { needsReview: true, url: { in: args } };
  const { count } = await getPrisma().sourceCheck.updateMany({
    where,
    data: { needsReview: false },
  });
  console.log(`Marked ${count} page(s) as reviewed.`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "check") return check();
  if (command === "review") return review();
  if (command === "ack") return ack(args);
  throw new Error(
    "Usage: tsx src/pipeline/cli.ts <check | review | ack <url|all>>",
  );
}

async function disconnect() {
  try {
    await getPrisma().$disconnect();
  } catch {
    // No client was created (e.g. DATABASE_URL is missing).
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(disconnect);
