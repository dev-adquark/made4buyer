import { checkRobots } from "@/lib/net/robots";
import { freeFetchOnly } from "@/lib/net/outbound-block";
import { LOGO_USER_AGENT } from "@/lib/net/page-parts";
import { safeFetch } from "@/lib/net/safe-fetch";
import { comparisonImageAllowed, type VerifiedMakers } from "./comparison-images";

/** The Referer a visitor's browser sends: an image that is closed to it is no use. */
export const siteUrl = () => (process.env.NEXT_PUBLIC_SITE_URL || "https://made4buyers.com").replace(/\/+$/, "");

export type Probe = { result: "OK" | "BROKEN" | "UNKNOWN"; reason: string | null };

/** Whether `src` answers now with an image a visitor of another site may show. */
export async function probeComparisonImage(src: string, domain: string, verified?: VerifiedMakers): Promise<Probe> {
  return freeFetchOnly((u) => comparisonImageAllowed(u.toString(), domain, verified), async () => {
    const robots = await checkRobots(src).catch(() => ({ allowed: false, reason: "robots.txt could not be read" }));
    if (!robots.allowed) return { result: "UNKNOWN", reason: robots.reason ?? "robots.txt disallows the image" };
    const opts = { timeoutMs: 8_000, maxRedirects: 3, standardPortsOnly: true, headers: { "User-Agent": LOGO_USER_AGENT(), Accept: "image/*", Referer: `${siteUrl()}/` } };
    let res = await safeFetch(src, { ...opts, method: "HEAD" });
    if (!res.error && [403, 404, 405, 501].includes(res.status)) res = await safeFetch(src, { ...opts, headers: { ...opts.headers, Range: "bytes=0-0" } });
    // A redirect to a host the rule refuses leaves no usable image.
    if (res.error) return { result: res.error.kind === "BLOCKED_HOST" ? "BROKEN" : "UNKNOWN", reason: `${res.error.kind}: ${res.error.message}`.slice(0, 200) };
    if (res.headers["cf-mitigated"]) return { result: "UNKNOWN", reason: "bot challenge" };
    if (res.status === 404 || res.status === 410) return { result: "BROKEN", reason: `HTTP ${res.status}` };
    if (res.status !== 200 && res.status !== 206) return { result: "UNKNOWN", reason: `HTTP ${res.status}` };
    const type = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    const length = Number(res.headers["content-length"] ?? "");
    if (Number.isFinite(length) && res.headers["content-length"] !== undefined && res.status === 200 && length > 0 && length < 1_000) return { result: "BROKEN", reason: `only ${length} bytes (a placeholder, not a photo)` };
    if (!type.startsWith("image/") || type === "image/svg+xml") return { result: "BROKEN", reason: `content-type "${type || "none"}"` };
    const policy = (res.headers["cross-origin-resource-policy"] ?? "").trim().toLowerCase();
    if (policy === "same-origin" || policy === "same-site") return { result: "BROKEN", reason: `closed to other sites (Cross-Origin-Resource-Policy: ${policy})` };
    return { result: "OK", reason: null };
  });
}

