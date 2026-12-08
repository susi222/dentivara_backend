import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NO_AUTOMATED_ACCESS } from "../src/pipeline/restricted";
import {
  ALLOW_ALL,
  delayMs,
  isAllowed,
  parseRobots,
} from "../src/pipeline/robots";
import { parseSchoolsCsv } from "../src/schools/dataset";

const url = (p: string) => `https://dental.example.edu${p}`;

describe("parseRobots / isAllowed", () => {
  it("uses the * group and the longest matching rule", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow: /admissions/\nAllow: /admissions/international\n",
    );
    expect(isAllowed(rules, url("/admissions/apply"))).toBe(false);
    expect(isAllowed(rules, url("/admissions/international-dentists"))).toBe(
      true,
    );
    expect(isAllowed(rules, url("/about"))).toBe(true);
  });

  it("prefers a group for our own product token over *", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow:\n\nUser-agent: SchoolDataCheck\nDisallow: /\n",
    );
    expect(isAllowed(rules, url("/programs"))).toBe(false);
  });

  it("blocks everything when only named search engines are let in", () => {
    const rules = parseRobots(
      "User-agent: Googlebot\nUser-agent: Bingbot\nAllow: /\n\nUser-agent: *\nDisallow: /\n",
    );
    expect(isAllowed(rules, url("/program/dds-international"))).toBe(false);
  });

  it("supports * wildcards and $ anchors", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow: /*.pdf$\nDisallow: /search*\n",
    );
    expect(isAllowed(rules, url("/files/guide.pdf"))).toBe(false);
    expect(isAllowed(rules, url("/files/guide.pdf.html"))).toBe(true);
    expect(isAllowed(rules, url("/search?q=idp"))).toBe(false);
  });

  it("an empty Disallow or no robots.txt allows everything", () => {
    expect(
      isAllowed(parseRobots("User-agent: *\nDisallow:\n"), url("/x")),
    ).toBe(true);
    expect(isAllowed(ALLOW_ALL, url("/x"))).toBe(true);
  });
});

describe("delayMs", () => {
  it("follows Crawl-delay, with at least 1 second and at most 60", () => {
    expect(delayMs(parseRobots("User-agent: *\nCrawl-delay: 10\n"))).toBe(
      10_000,
    );
    expect(delayMs(parseRobots("User-agent: *\nCrawl-delay: 0.2\n"))).toBe(
      1_000,
    );
    expect(delayMs(parseRobots("User-agent: *\nCrawl-delay: 600\n"))).toBe(
      60_000,
    );
    expect(delayMs(ALLOW_ALL)).toBe(1_000);
  });
});

describe("NO_AUTOMATED_ACCESS", () => {
  it("names only schools that are in the dataset", () => {
    const csv = readFileSync(
      path.join(__dirname, "../prisma/data/dental_schools.csv"),
      "utf-8",
    );
    const slugs = new Set(parseSchoolsCsv(csv).map((s) => s.slug));
    for (const slug of Object.keys(NO_AUTOMATED_ACCESS))
      expect(slugs, slug).toContain(slug);
  });
});
