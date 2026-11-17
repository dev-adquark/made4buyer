import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { config } from "@/lib/config";
import { stripExternalLinks } from "@/lib/data-api/content-shared";
import { handleDataApi, matchRoute, redact } from "@/lib/data-api/handler";
import { createKey, keyState, revokeKey, updateKey } from "@/lib/data-api/keys";
import { setDataApiEnabled } from "@/lib/data-api/switch";
import { pathAllowed } from "@/lib/data-api/auth";
import { resetDb } from "../support/db";

const get = (path: string, key?: string, headers: Record<string, string> = {}, method = "GET") =>
  handleDataApi(new Request(`http://localhost/api/data/v1${path}`, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers } }), path.split("?")[0].split("/").filter(Boolean));
const ctx = { actor: "admin@test" };

beforeEach(async () => {
  await resetDb();
});

describe("data API: keys and limits (server-side)", () => {
  it("refuses a request with no key, a wrong key, and shows nothing", async () => {
    expect((await get("/")).status).toBe(401);
    expect((await get("/", "m4b_wrong")).status).toBe(401);
    const body = await (await get("/", "m4b_wrong")).json();
    expect(body.error.code).toBe("invalid_key");
    expect(JSON.stringify(body)).not.toMatch(/hash|prefix/);
  });

  it("accepts a good key (Bearer or x-api-key), never reads a key from the URL", async () => {
    const { key } = await createKey({ name: "t", createdBy: "a" });
    expect((await get("/", key)).status).toBe(200);
    expect((await get("/", undefined, { "x-api-key": key })).status).toBe(200);
    expect((await get(`/?key=${key}`)).status).toBe(401);
  });

  it("stores only a hash: the plaintext key is nowhere in the database", async () => {
    const { key, row } = await createKey({ name: "t", createdBy: "a" });
    const stored = JSON.stringify(await db.dataApiKey.findMany());
    expect(stored).not.toContain(key);
    expect(row.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(key.startsWith(row.prefix)).toBe(true);
  });

  it("pause, resume, revoke and expiry take effect on the next request", async () => {
    const { key, row } = await createKey({ name: "t", createdBy: "a" });
    await updateKey(row.id, { enabled: false });
    expect((await get("/", key)).status).toBe(401);
    await updateKey(row.id, { enabled: true });
    expect((await get("/", key)).status).toBe(200);
    await updateKey(row.id, { expiresAt: new Date(Date.now() - 1000) });
    expect((await get("/", key)).status).toBe(401);
    await updateKey(row.id, { expiresAt: null });
    expect((await get("/", key)).status).toBe(200);
    await revokeKey(row.id);
    expect((await get("/", key)).status).toBe(401);
    await updateKey(row.id, { enabled: true });
    expect(keyState((await db.dataApiKey.findUniqueOrThrow({ where: { id: row.id } })))).toBe("revoked"); // revocation is permanent
    expect((await get("/", key)).status).toBe(401);
  });

  it("the master switch turns every key off", async () => {
    const { key } = await createKey({ name: "t", createdBy: "a" });
    await setDataApiEnabled(false, ctx);
    expect((await get("/", key)).status).toBe(503);
    await setDataApiEnabled(true, ctx);
    expect((await get("/", key)).status).toBe(200);
  });

  it("per-minute limit and daily quota are enforced", async () => {
    const a = await createKey({ name: "rate", createdBy: "a", ratePerMinute: 3 });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await get("/", a.key)).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    const b = await createKey({ name: "quota", createdBy: "a", dailyQuota: 2 });
    const q = [];
    for (let i = 0; i < 4; i++) q.push((await get("/", b.key)).status);
    expect(q).toEqual([200, 200, 429, 429]);
  });

  it("a key limited to route prefixes cannot read other routes", () => {
    expect(pathAllowed([], "/content")).toBe(true);
    expect(pathAllowed(["/content"], "/content/x")).toBe(true);
    expect(pathAllowed(["/content"], "/contentx")).toBe(false);
    expect(pathAllowed(["/deals"], "/content")).toBe(false);
  });

  it("is read-only: every write method is refused", async () => {
    const { key } = await createKey({ name: "t", createdBy: "a" });
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect((await get("/", key, {}, m)).status).toBe(405);
  });

  it("guessing keys is throttled per client address", async () => {
    const codes = [];
    for (let i = 0; i < 25; i++) codes.push((await get("/", `m4b_guess${i}`, { "x-forwarded-for": "9.9.9.9" })).status);
    expect(codes.slice(0, 20).every((c) => c === 401)).toBe(true);
    expect(codes.slice(21).every((c) => c === 429)).toBe(true);
  });

  it("every request is logged, with the outcome, and never with the key", async () => {
    const { key } = await createKey({ name: "t", createdBy: "a" });
    await get("/?x=1", key);
    await get("/", "m4b_wrong");
    const rows = await db.dataApiRequest.findMany({ orderBy: { at: "asc" } });
    expect(rows.map((r) => r.status)).toEqual([200, 401]);
    expect(JSON.stringify(rows)).not.toContain(key);
    expect((await db.dataApiKey.findFirstOrThrow()).requestCount).toBe(1);
  });

  it("a key put in the URL is never stored in the request log; unknown routes and throttled guessers are not logged at all", async () => {
    const { key } = await createKey({ name: "t", createdBy: "a" });
    await get(`/?key=${key}&x=1`);
    await get(`/${key}`);
    await get("/nope-1");
    await get("/", key, {}, "POST");
    const rows = await db.dataApiRequest.findMany();
    expect(JSON.stringify(rows)).not.toContain(key);
    expect(rows.map((r) => r.path)).toEqual(["/"]); // only the real route; 404 and 405 are not stored
    expect(redact("a=1&api_key=abc&token=zzz&m4b_AbC-1_x")).toBe("a=1&api_key=[redacted]&token=[redacted]&[redacted]");
  });

  it("route patterns match only whole segments", () => {
    expect(matchRoute("/content/:slug", ["content", "abc"])).toEqual({ slug: "abc" });
    expect(matchRoute("/content/:slug", ["content"])).toBeNull();
    expect(matchRoute("/content", ["content", "abc"])).toBeNull();
  });
});

describe("data API: saved data only, no paid or outside call is possible", () => {
  const SKIP = new Set(["node_modules"]);
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (SKIP.has(f) ? [] : statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : f.endsWith(".ts") || f.endsWith(".tsx") ? [join(dir, f)] : []));
  const FORBIDDEN = [
    /safe-fetch/, /api-guard/, /price-search\/client/, /pipeline\/apify/, /pipeline\/ai-guides/, /feed\/products/, /feed\/fallback/, /commerce\/pipeline/,
    /pipeline\/content-rewrite/, /pipeline\/images/, /lib\/images\/(enrich|pexels|provider)/, /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /from\s+["']node:(http|https|net|tls)["']/, /from\s+["'](axios|undici|got|node-fetch)["']/,
  ];

  it("no file of the data API (or its route) imports anything that can make an outside call", () => {
    const sources = [...files("lib/data-api"), "app/api/data/v1/[[...path]]/route.ts"];
    expect(sources.length).toBeGreaterThan(8);
    for (const f of sources) {
      const text = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      for (const rx of FORBIDDEN) expect(text, `${f} must not match ${rx}`).not.toMatch(rx);
    }
  });

  it("nothing in the data API ever calls fetch while answering (every route, with the network blocked)", async () => {
    const { ROUTES } = await import("@/lib/data-api/routes");
    const spy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("outside call attempted"));
    try {
      const { key } = await createKey({ name: "t", createdBy: "a", ratePerMinute: 6000, dailyQuota: 0 });
      for (const r of ROUTES) {
        const path = r.path.replace(/:[a-z]+/g, "some-slug");
        const res = await get(`${path}${path === "/search" ? "?q=laptop" : ""}`, key);
        expect([200, 404], `${r.path} -> ${res.status}`).toContain(res.status);
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("data API: third-party links are removed from text", () => {
  it("strips markdown, bare, protocol-relative and scheme-less external links; keeps our own", () => {
    const own = `${config.siteUrl()}/review/x`;
    const out = stripExternalLinks(`See [a](https://other.com/p), [b](//evil.com/p), [c](/\\evil.com), [d](${own}), [e](/category/laptops), plain https://other.com/x and www.other.com/y here`);
    expect(out).not.toMatch(/other\.com|evil\.com/);
    expect(out).toContain(own);
    expect(out).toContain("/category/laptops");
  });
});
