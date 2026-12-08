import { describe, expect, it } from "vitest";
import { decide, pageFingerprint } from "../src/pipeline/check";

describe("pageFingerprint", () => {
  it("keeps visible text and ignores scripts, navigation and copyright lines", () => {
    const page = (year: number) =>
      `<nav>Menu</nav><main><h1>IDP</h1><p>TOEFL&nbsp;100</p><script>x()</script></main><p>© ${year} University</p>`;
    expect(pageFingerprint(page(2026))).toBe("IDP\nTOEFL 100");
    expect(pageFingerprint(page(2026))).toBe(pageFingerprint(page(2027)));
  });
});

describe("decide", () => {
  const now = new Date("2026-11-20T00:00:00Z");
  const seen = { contentHash: "a", needsReview: false, lastChangedAt: null };

  it("records the first reading as a baseline", () => {
    expect(decide({ hash: "a", note: "" }, null, now)).toMatchObject({
      status: "BASELINE",
      needsReview: false,
    });
  });

  it("flags a changed page and stays quiet when nothing changed", () => {
    expect(decide({ hash: "a", note: "" }, seen, now)).toMatchObject({
      status: "UNCHANGED",
      needsReview: false,
    });
    expect(decide({ hash: "b", note: "" }, seen, now)).toMatchObject({
      status: "CHANGED",
      needsReview: true,
      lastChangedAt: now,
    });
  });

  it("flags a page that cannot be read but keeps its last good fingerprint", () => {
    expect(decide({ hash: null, note: "HTTP 403" }, seen, now)).toMatchObject({
      status: "BLOCKED",
      needsReview: true,
      contentHash: "a",
    });
  });

  it("keeps a pending review until it is acknowledged", () => {
    const pending = { ...seen, needsReview: true };
    expect(decide({ hash: "a", note: "" }, pending, now)).toMatchObject({
      status: "UNCHANGED",
      needsReview: true,
    });
  });
});
