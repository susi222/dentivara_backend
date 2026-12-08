/**
 * robots.txt support for the page checker (RFC 9309): which pages a site asks automated tools
 * not to read, and how long to wait between requests (the non-standard but common Crawl-delay).
 *
 * Rules are taken from the group for our product token ("SchoolDataCheck") if the site has one,
 * otherwise from the "*" group. The longest matching Allow/Disallow path wins; a tie goes to
 * Allow. "*" in a path matches anything and a trailing "$" anchors the end.
 */

/** The product token in our User-Agent, matched against "User-agent:" lines. */
export const ROBOTS_AGENT = "schooldatacheck";

/** Never wait less than this between two requests to the same site. */
export const MIN_DELAY_MS = 1_000;
/** A Crawl-delay above this is capped (and reported), so one site can't stall the run. */
export const MAX_DELAY_MS = 60_000;

type Rule = { allow: boolean; path: string };
export type RobotsRules = {
  rules: Rule[];
  /** Seconds the site asks us to wait between requests; null if it sets none. */
  crawlDelay: number | null;
};

export const ALLOW_ALL: RobotsRules = { rules: [], crawlDelay: null };

/** Parses robots.txt and keeps the group that applies to us. */
export function parseRobots(text: string, agent = ROBOTS_AGENT): RobotsRules {
  type Group = { agents: string[]; rules: Rule[]; crawlDelay: number | null };
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();

    if (key === "user-agent") {
      // Consecutive User-agent lines share one group.
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      // An empty Disallow allows everything: no rule to add.
      if (value) current.rules.push({ allow: key === "allow", path: value });
    } else if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0)
        current.crawlDelay = seconds;
    }
  }

  const ours = groups.filter((g) =>
    g.agents.some((a) => a !== "*" && agent.includes(a)),
  );
  const chosen = ours.length
    ? ours
    : groups.filter((g) => g.agents.includes("*"));
  if (chosen.length === 0) return ALLOW_ALL;
  const delays = chosen
    .map((g) => g.crawlDelay)
    .filter((d): d is number => d !== null);
  return {
    rules: chosen.flatMap((g) => g.rules),
    crawlDelay: delays.length ? Math.max(...delays) : null,
  };
}

function pathMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const regex = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${regex}${anchored ? "$" : ""}`).test(path);
}

/** Whether robots.txt lets us read this URL's path (and query). */
export function isAllowed(rules: RobotsRules, url: string): boolean {
  const { pathname, search } = new URL(url);
  const path = decodeURIComponent(pathname) + search;
  let best: Rule | null = null;
  for (const rule of rules.rules) {
    if (!pathMatches(rule.path, path)) continue;
    const longer = !best || rule.path.length > best.path.length;
    const tieAllow =
      best && rule.path.length === best.path.length && rule.allow;
    if (longer || tieAllow) best = rule;
  }
  return best ? best.allow : true;
}

/** The wait between requests to one site: its Crawl-delay, at least 1 s, at most 60 s. */
export function delayMs(rules: RobotsRules): number {
  const asked = (rules.crawlDelay ?? 0) * 1000;
  return Math.min(Math.max(asked, MIN_DELAY_MS), MAX_DELAY_MS);
}

/**
 * Reads a site's robots.txt. Per RFC 9309: a missing file (4xx) allows everything; a server
 * error or no answer means we must assume everything is disallowed.
 */
export async function fetchRobots(
  origin: string,
  userAgent: string,
  timeoutMs = 20_000,
): Promise<RobotsRules | "unreachable"> {
  try {
    const response = await fetch(`${origin}/robots.txt`, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": userAgent },
    });
    if (response.status >= 400 && response.status < 500) return ALLOW_ALL;
    if (!response.ok) return "unreachable";
    return parseRobots(await response.text());
  } catch {
    return "unreachable";
  }
}
