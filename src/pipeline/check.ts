import { createHash } from "node:crypto";

/**
 * Change detection for the official program pages listed in the dataset's "Official Program
 * Page" column. The check never edits school data: it records each page's fingerprint and flags
 * pages that changed or could not be read, so a person re-checks them and updates the CSV.
 */

// Generic client name; no personal or project details are sent to the schools' sites.
export const USER_AGENT = "Mozilla/5.0 (compatible; SchoolDataCheck/1.0)";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  ndash: "-",
  mdash: "-",
};

function decodeEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (match, code: string) => {
      if (code[0] === "#") {
        const n =
          code[1].toLowerCase() === "x"
            ? parseInt(code.slice(2), 16)
            : parseInt(code.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : match;
      }
      return ENTITIES[code.toLowerCase()] ?? match;
    },
  );
}

/**
 * The visible text of a page, one line per block, without scripts, styles, navigation, or lines
 * that change on every visit (copyright years, "last updated" stamps).
 */
export function pageFingerprint(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<(script|style|svg|noscript|nav|header|footer)\b[\s\S]*?<\/\1>/gi,
      "",
    )
    .replace(/\s+/g, " ")
    .replace(/<[^>]+>/g, "\n");
  return decodeEntities(stripped)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(
      (line) =>
        line && !/^(©|copyright|last (updated|modified|reviewed))/i.test(line),
    )
    .join("\n");
}

export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export type CheckStatus = "BASELINE" | "UNCHANGED" | "CHANGED" | "BLOCKED";

export type Reading = { hash: string | null; note: string };
export type Previous = {
  contentHash: string | null;
  needsReview: boolean;
  lastChangedAt: Date | null;
} | null;

/**
 * The stored state after reading a page. A change or a failed read needs review; a pending
 * review stays pending until a person runs `npm run pipeline:ack`.
 */
export function decide(reading: Reading, previous: Previous, now: Date) {
  if (reading.hash === null) {
    return {
      status: "BLOCKED" as CheckStatus,
      needsReview: true,
      contentHash: previous?.contentHash ?? null,
      lastChangedAt: previous?.lastChangedAt ?? null,
    };
  }
  if (!previous?.contentHash) {
    return {
      status: "BASELINE" as CheckStatus,
      needsReview: previous?.needsReview ?? false,
      contentHash: reading.hash,
      lastChangedAt: previous?.lastChangedAt ?? null,
    };
  }
  if (previous.contentHash !== reading.hash) {
    return {
      status: "CHANGED" as CheckStatus,
      needsReview: true,
      contentHash: reading.hash,
      lastChangedAt: now,
    };
  }
  return {
    status: "UNCHANGED" as CheckStatus,
    needsReview: previous.needsReview,
    contentHash: reading.hash,
    lastChangedAt: previous.lastChangedAt,
  };
}

/** Reads one page. Returns a null hash (with the reason) when the page cannot be read. */
export async function readPage(
  url: string,
  timeoutMs = 30_000,
): Promise<Reading> {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": USER_AGENT },
    });
    const body = await response.text();
    if (response.status !== 200)
      return {
        hash: null,
        note: `HTTP ${response.status}${/just a moment|cf-chl/i.test(body) ? " (Cloudflare bot check)" : ""} - open it in a browser`,
      };
    const text = pageFingerprint(body);
    if (text.length < 200)
      return {
        hash: null,
        note: "Page loaded but had almost no text (browser check or script-only page) - open it in a browser",
      };
    return { hash: sha256(text), note: "" };
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return {
      hash: null,
      note: `Could not connect (${cause ?? (error instanceof Error ? error.message : String(error))}) - open it in a browser`,
    };
  }
}
