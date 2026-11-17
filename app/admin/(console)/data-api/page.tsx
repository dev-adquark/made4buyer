import { Prisma } from "@prisma/client";
import Link from "next/link";
import { ActionForm, Badge, Stat, when } from "@/components/admin-ui";
import DataApiKeyForm from "@/components/data-api-key-form";
import Flash from "@/components/flash";
import { requireAdminPage, param, type SearchParams } from "@/lib/admin/guard";
import { keyState, type KeyState } from "@/lib/data-api/keys";
import { ROUTES } from "@/lib/data-api/routes";
import { dataApiEnabled } from "@/lib/data-api/switch";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata = { title: "Data API" };

const PAGE = "/admin/data-api";
const STATE_TONE: Record<KeyState, "ok" | "warn" | "error" | "neutral"> = { active: "ok", paused: "warn", expired: "neutral", revoked: "error" };
const CLASSES = ["2xx", "3xx", "4xx", "5xx"] as const;

function ErrorNotice({ what }: { what: string }) {
  return (
    <p className="notice warn">
      Could not read {what}. Run the migration (<code>prisma migrate deploy</code>) if the Data API tables do not exist yet.
    </p>
  );
}

async function safe<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

export default async function DataApiPage({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const sp = await searchParams;
  const keyFilter = param(sp, "key") ?? "";
  const classRaw = param(sp, "status") ?? "";
  const statusClass = (CLASSES as readonly string[]).includes(classRaw) ? classRaw : "";

  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const days14 = new Date(todayStart.getTime() - 13 * 86_400_000);
  const days7 = new Date(todayStart.getTime() - 6 * 86_400_000);

  const where: Prisma.DataApiRequestWhereInput = {};
  if (keyFilter) where.keyId = keyFilter;
  if (statusClass) {
    const lo = Number(statusClass[0]) * 100;
    where.status = { gte: lo, lt: lo + 100 };
  }

  const [enabled, keys, todayRows, perDay, perRoute, errors, recent] = await Promise.all([
    safe(dataApiEnabled),
    safe(() => db.dataApiKey.findMany({ orderBy: { createdAt: "desc" } })),
    safe(() => db.dataApiRequest.groupBy({ by: ["keyId"], where: { at: { gte: todayStart } }, _count: { _all: true } })),
    safe(() => db.$queryRaw<Array<{ day: Date; n: bigint }>>(Prisma.sql`SELECT date_trunc('day', "at" AT TIME ZONE 'UTC') AS day, count(*) AS n FROM data_api_requests WHERE "at" >= ${days14} GROUP BY 1 ORDER BY 1 DESC`)),
    safe(() => db.dataApiRequest.groupBy({ by: ["path"], where: { at: { gte: days7 } }, _count: { _all: true }, orderBy: { _count: { path: "desc" } }, take: 10 })),
    safe(() => db.dataApiRequest.groupBy({ by: ["status", "code"], where: { at: { gte: days7 }, status: { gte: 400 } }, _count: { _all: true }, orderBy: { _count: { status: "desc" } }, take: 30 })),
    safe(() => db.dataApiRequest.findMany({ where, orderBy: { at: "desc" }, take: 100 })),
  ]);

  const todayByKey = new Map((todayRows ?? []).map((r) => [r.keyId ?? "", r._count._all]));
  const nameById = new Map((keys ?? []).map((k) => [k.id, k.name]));
  const active = (keys ?? []).filter((k) => keyState(k) === "active").length;
  const maxDay = Math.max(1, ...(perDay ?? []).map((d) => Number(d.n)));

  return (
    <>
      <h1>Data API</h1>
      <p className="muted">
        A read-only API (<code>/api/data/v1/*</code>) over data already saved in the database. Every request needs a key. Manage keys, limits and the master switch here.
      </p>
      <Flash ok={param(sp, "ok")} error={param(sp, "error")} />

      <h2>Master switch</h2>
      {enabled === null ? (
        <ErrorNotice what="the switch" />
      ) : (
        <div className="toolbar">
          <Badge value={enabled ? "ON" : "OFF"} tone={enabled ? "ok" : "error"} />
          <span className="small muted">{enabled ? "Requests with a valid key are served." : "Every request is refused with 503."}</span>
          <ActionForm action="/api/admin/data-api" fields={{ action: "toggle-switch", enabled: String(!enabled) }} label={enabled ? "Switch off" : "Switch on"} returnTo={PAGE} confirm={enabled ? "Switch the Data API off? Every client will get 503." : undefined} className={enabled ? "btn small danger" : "btn small primary"} />
        </div>
      )}

      <h2>Generate API key</h2>
      <DataApiKeyForm />

      <h2>Keys</h2>
      {keys === null ? (
        <ErrorNotice what="the keys" />
      ) : keys.length === 0 ? (
        <p className="muted">No keys yet.</p>
      ) : (
        <>
          <p className="small muted">
            {keys.length} keys, {active} active. Revoking is permanent.
          </p>
          <div className="table-wrap">
            <table className="table responsive" data-testid="data-api-keys">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Prefix</th>
                  <th scope="col">State</th>
                  <th scope="col">Created</th>
                  <th scope="col">Last used</th>
                  <th scope="col">Requests</th>
                  <th scope="col">Today</th>
                  <th scope="col">Limits</th>
                  <th scope="col">Allowed prefixes</th>
                  <th scope="col">Expiry</th>
                  <th scope="col">Controls</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => {
                  const state = keyState(k);
                  const today = todayByKey.get(k.id) ?? 0;
                  const editable = state !== "revoked";
                  return (
                    <tr key={k.id}>
                      <td data-label="Name">
                        <strong>{k.name}</strong>
                        <div className="small muted">by {k.createdBy}</div>
                      </td>
                      <td data-label="Prefix">
                        <code>{k.prefix}…</code>
                      </td>
                      <td data-label="State">
                        <Badge value={state} tone={STATE_TONE[state]} />
                      </td>
                      <td data-label="Created" className="small">
                        {when(k.createdAt)}
                      </td>
                      <td data-label="Last used" className="small">
                        {when(k.lastUsedAt)}
                      </td>
                      <td data-label="Requests">{k.requestCount}</td>
                      <td data-label="Today">{k.dailyQuota ? `${today} / ${k.dailyQuota}` : today}</td>
                      <td data-label="Limits" className="small">
                        {k.ratePerMinute}/min
                        <br />
                        {k.dailyQuota ? `${k.dailyQuota}/day` : "no daily quota"}
                      </td>
                      <td data-label="Allowed prefixes" className="small">
                        {k.allowedPaths.length ? k.allowedPaths.map((p) => <code key={p}>{p} </code>) : <span className="muted">all routes</span>}
                      </td>
                      <td data-label="Expiry" className="small">
                        {k.expiresAt ? when(k.expiresAt) : "never"}
                      </td>
                      <td data-label="Controls">
                        {editable && (
                          <>
                            <ActionForm action="/api/admin/data-api" fields={{ action: state === "paused" ? "resume" : "pause", id: k.id }} label={state === "paused" ? "Resume" : "Pause"} returnTo={PAGE} />{" "}
                            <ActionForm action="/api/admin/data-api" fields={{ action: "revoke-key", id: k.id }} label="Revoke" returnTo={PAGE} confirm={`Revoke “${k.name}” permanently? It can never be used again.`} className="btn small danger" />
                            <details>
                              <summary className="small">Edit</summary>
                              <form action="/api/admin/data-api" method="post">
                                <input type="hidden" name="action" value="update-key" />
                                <input type="hidden" name="id" value={k.id} />
                                <input type="hidden" name="returnTo" value={PAGE} />
                                <div className="field">
                                  <label htmlFor={`n-${k.id}`}>Name</label>
                                  <input id={`n-${k.id}`} name="name" defaultValue={k.name} required maxLength={80} />
                                </div>
                                <div className="field">
                                  <label htmlFor={`r-${k.id}`}>Per minute</label>
                                  <input id={`r-${k.id}`} name="ratePerMinute" type="number" min={1} max={6000} defaultValue={k.ratePerMinute} />
                                </div>
                                <div className="field">
                                  <label htmlFor={`q-${k.id}`}>Daily quota (0 = none)</label>
                                  <input id={`q-${k.id}`} name="dailyQuota" type="number" min={0} max={10000000} defaultValue={k.dailyQuota} />
                                </div>
                                <div className="field">
                                  <label htmlFor={`p-${k.id}`}>Allowed prefixes</label>
                                  <input id={`p-${k.id}`} name="allowedPaths" defaultValue={k.allowedPaths.join(",")} placeholder="/content,/deals" />
                                </div>
                                <div className="field">
                                  <label htmlFor={`e-${k.id}`}>Expiry (empty = never)</label>
                                  <input id={`e-${k.id}`} name="expiresAt" type="date" defaultValue={k.expiresAt ? k.expiresAt.toISOString().slice(0, 10) : ""} />
                                </div>
                                <button className="btn small primary" type="submit">
                                  Save
                                </button>
                              </form>
                            </details>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2>Usage</h2>
      {perDay === null || perRoute === null || errors === null ? (
        <ErrorNotice what="usage" />
      ) : (
        <>
          <div className="stats">
            <Stat label="Requests today (UTC)" value={(todayRows ?? []).reduce((s, r) => s + r._count._all, 0)} />
            <Stat label="Requests, 14 days" value={perDay.reduce((s, d) => s + Number(d.n), 0)} />
            <Stat label="Errors, 7 days" value={errors.reduce((s, e) => s + e._count._all, 0)} />
          </div>
          <h3>Requests per day (14 days, UTC)</h3>
          {perDay.length === 0 ? (
            <p className="muted">No requests yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col">Requests</th>
                    <th scope="col" aria-label="Bar" />
                  </tr>
                </thead>
                <tbody>
                  {perDay.map((d) => (
                    <tr key={d.day.toISOString()}>
                      <td>{d.day.toISOString().slice(0, 10)}</td>
                      <td>{Number(d.n)}</td>
                      <td style={{ width: "50%" }}>
                        <div style={{ height: 8, background: "currentColor", opacity: 0.35, width: `${Math.max(2, (Number(d.n) / maxDay) * 100)}%` }} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3>Top routes (7 days)</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Path</th>
                  <th scope="col">Requests</th>
                </tr>
              </thead>
              <tbody>
                {perRoute.map((r) => (
                  <tr key={r.path}>
                    <td>
                      <code>{r.path}</code>
                    </td>
                    <td>{r._count._all}</td>
                  </tr>
                ))}
                {perRoute.length === 0 && (
                  <tr>
                    <td colSpan={2} className="muted">
                      No requests in the last 7 days.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <h3>Errors by status and code (7 days)</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Code</th>
                  <th scope="col">Count</th>
                </tr>
              </thead>
              <tbody>
                {errors.map((e) => (
                  <tr key={`${e.status}-${e.code}`}>
                    <td>{e.status}</td>
                    <td>{e.code ? <code>{e.code}</code> : "—"}</td>
                    <td>{e._count._all}</td>
                  </tr>
                ))}
                {errors.length === 0 && (
                  <tr>
                    <td colSpan={3} className="muted">
                      No errors in the last 7 days.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2>Recent requests</h2>
      <form className="toolbar" method="get" action={PAGE}>
        <label className="visually-hidden" htmlFor="f-key">
          Key
        </label>
        <select id="f-key" name="key" defaultValue={keyFilter}>
          <option value="">All keys</option>
          {(keys ?? []).map((k) => (
            <option key={k.id} value={k.id}>
              {k.name} ({k.prefix}…)
            </option>
          ))}
        </select>
        <label className="visually-hidden" htmlFor="f-status">
          Status class
        </label>
        <select id="f-status" name="status" defaultValue={statusClass}>
          <option value="">All statuses</option>
          {CLASSES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button className="btn small" type="submit">
          Filter
        </button>
        {(keyFilter || statusClass) && (
          <Link className="btn small" href={PAGE}>
            Clear
          </Link>
        )}
      </form>
      {recent === null ? (
        <ErrorNotice what="the request log" />
      ) : (
        <div className="table-wrap">
          <table className="table responsive" data-testid="data-api-requests">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Key</th>
                <th scope="col">Method</th>
                <th scope="col">Path</th>
                <th scope="col">Query</th>
                <th scope="col">Status</th>
                <th scope="col">Code</th>
                <th scope="col">ms</th>
                <th scope="col">IP hash</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.id}>
                  <td data-label="Time" className="small">
                    {when(r.at)}
                  </td>
                  <td data-label="Key">{r.keyId ? (nameById.get(r.keyId) ?? "deleted key") : <span className="muted">none</span>}</td>
                  <td data-label="Method">{r.method}</td>
                  <td data-label="Path">
                    <code>{r.path}</code>
                  </td>
                  <td data-label="Query" className="small">
                    {r.query ? <code>{r.query}</code> : "—"}
                  </td>
                  <td data-label="Status">
                    <Badge value={String(r.status)} tone={r.status < 400 ? "ok" : r.status < 500 ? "warn" : "error"} />
                  </td>
                  <td data-label="Code" className="small">
                    {r.code ?? "—"}
                  </td>
                  <td data-label="ms">{r.durationMs}</td>
                  <td data-label="IP hash" className="small">
                    <code>{r.ipHash ?? "—"}</code>
                  </td>
                </tr>
              ))}
              {recent.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted">
                    No requests match.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <h2>Documentation</h2>
      <div className="callout">
        <span className="label">Guarantee</span>
        The Data API is read-only. It returns saved data only (published content, as shown on the site) and never calls a paid or external API. Base URL: <code>/api/data/v1</code>. Send the key as <code>Authorization: Bearer YOUR_KEY</code>.
      </div>
      <pre className="small" style={{ overflowX: "auto" }}>
        {`curl -H "Authorization: Bearer m4b_YOUR_KEY" "https://YOUR-SITE/api/data/v1${ROUTES[0]?.path ?? "/"}"`}
        {ROUTES[1] ? `\ncurl -H "Authorization: Bearer m4b_YOUR_KEY" "https://YOUR-SITE/api/data/v1${ROUTES[1].path.replace(/:[a-zA-Z]+/g, "example")}${ROUTES[1].query?.length ? `?${ROUTES[1].query[0].split(/[=\s]/)[0]}=...` : ""}"` : ""}
      </pre>
      <div className="table-wrap">
        <table className="table responsive" data-testid="data-api-routes">
          <thead>
            <tr>
              <th scope="col">Route</th>
              <th scope="col">Description</th>
              <th scope="col">Query parameters</th>
              <th scope="col">Example</th>
            </tr>
          </thead>
          <tbody>
            {ROUTES.map((r) => (
              <tr key={r.path}>
                <td data-label="Route">
                  <code>GET {r.path}</code>
                </td>
                <td data-label="Description" className="small">
                  {r.description}
                </td>
                <td data-label="Query parameters" className="small">
                  {r.query?.length ? r.query.map((q) => <code key={q}>{q} </code>) : "—"}
                </td>
                <td data-label="Example" className="small">
                  <code>{`curl -H "Authorization: Bearer m4b_YOUR_KEY" https://YOUR-SITE/api/data/v1${r.path.replace(/:[a-zA-Z]+/g, "example")}`}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
