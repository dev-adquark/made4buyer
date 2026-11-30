import { safeFetch } from "./safe-fetch";

/**
 * Canonical URLs and robots.txt, for every free direct fetch. Free of any paid-API import on purpose
 * (lib/commerce/reviewed-price depends on that); lib/pipeline/apify.ts re-exports these.
 */

const TRACKING = /^(utm_|fbclid$|gclid$|mc_|ref$|ref_src$|cmpid$|ito$)/i;

/** Canonical form used for dedupe and as the item id: lower-case host, no hash, no tracking params, no trailing slash. */
export function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.replace(/\/+$/, "");
    return u.toString();
  } catch {
    return null;
  }
}

/** Minimal robots.txt check for the `*` group: longest matching Allow/Disallow prefix wins. */
export function robotsAllows(robots: string, path: string): boolean {
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const line of robots.split(/\r?\n/)) {
    const m = line.replace(/#.*/, "").trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current) {
      lastWasAgent = false;
      if (value) current.rules.push({ allow: key === "allow", path: value });
    } else lastWasAgent = false;
  }
  // Every "User-agent: *" group applies (some sites split them, e.g. three separate * groups).
  const rules = groups.filter((g) => g.agents.includes("*")).flatMap((g) => g.rules);
  if (!rules.length) return true;
  let best: { allow: boolean; len: number } | null = null;
  for (const r of rules) {
    if (robotsPatternMatches(r.path, path) && (!best || r.path.length > best.len || (r.path.length === best.len && r.allow))) best = { allow: r.allow, len: r.path.length };
  }
  return best ? best.allow : true;
}

/**
 * robots.txt path match: `*` matches any run of characters, a trailing `$` anchors the end.
 * Iterative wildcard matching (no RegExp), so hostile rules cannot cause catastrophic backtracking.
 */
export function robotsPatternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const p = anchored ? pattern.slice(0, -1) : pattern;
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < path.length) {
    if (i < p.length && p[i] === "*") {
      star = i++;
      mark = j;
    } else if (i < p.length && p[i] === path[j]) {
      i++;
      j++;
    } else if (i === p.length && !anchored) {
      return true; // prefix match
    } else if (star >= 0) {
      i = star + 1;
      j = ++mark;
    } else return false;
  }
  while (i < p.length && p[i] === "*") i++;
  return i === p.length;
}

export async function checkRobots(url: string): Promise<{ allowed: boolean; reason?: string }> {
  const u = new URL(url);
  const res = await safeFetch(`${u.origin}/robots.txt`, { timeoutMs: 8000, maxRedirects: 3, readBody: true, maxBytes: 500_000, standardPortsOnly: true });
  // 4xx: the site publishes no rules. Unreachable or 5xx: don't crawl until it can be read.
  if (!res.ok) return res.status >= 400 && res.status < 500 ? { allowed: true, reason: "no robots.txt" } : { allowed: false, reason: `robots.txt could not be read (${res.status || res.error?.kind}); not crawling until it can` };
  return { allowed: robotsAllows(res.body ?? "", u.pathname + u.search) };
}
