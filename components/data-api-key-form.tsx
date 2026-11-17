"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Generates a Data API key. The key comes back in the JSON response only: it is shown once here and never put in a URL. */
export default function DataApiKeyForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ key: string; prefix: string } | null>(null);
  const [copied, setCopied] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/data-api", { method: "POST", headers: { Accept: "application/json" }, body: new FormData(form) });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; key?: string; prefix?: string; error?: string };
      if (!res.ok || !body.key) setError(body.error ?? "Could not create the key");
      else {
        setCreated({ key: body.key, prefix: body.prefix ?? "" });
        setCopied(false);
        form.reset();
      }
    } catch {
      setError("Network error");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function done() {
    setCreated(null);
    router.refresh();
  }

  return (
    <div>
      {created && (
        <div className="notice warn" role="alert" data-testid="data-api-new-key">
          <strong>Copy this key now. It cannot be shown again.</strong> Only a hash is stored; if it is lost, revoke it and generate a new one.
          <div style={{ margin: "10px 0" }}>
            <input readOnly value={created.key} aria-label="New API key" style={{ width: "100%", fontFamily: "monospace" }} onFocus={(e) => e.currentTarget.select()} />
          </div>
          <button type="button" className="btn small primary" onClick={copy}>
            {copied ? "Copied" : "Copy key"}
          </button>{" "}
          <button type="button" className="btn small" onClick={done}>
            I have saved it
          </button>
        </div>
      )}
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      <form onSubmit={submit}>
        <input type="hidden" name="action" value="create-key" />
        <div className="form-grid">
          <div className="field">
            <label htmlFor="dak-name">Name</label>
            <input id="dak-name" name="name" required maxLength={80} placeholder="e.g. Partner site" />
          </div>
          <div className="field">
            <label htmlFor="dak-rate">Requests per minute</label>
            <input id="dak-rate" name="ratePerMinute" type="number" min={1} max={6000} defaultValue={60} />
          </div>
          <div className="field">
            <label htmlFor="dak-quota">Daily quota (0 = none)</label>
            <input id="dak-quota" name="dailyQuota" type="number" min={0} max={10000000} defaultValue={5000} />
          </div>
          <div className="field">
            <label htmlFor="dak-paths">Allowed route prefixes</label>
            <input id="dak-paths" name="allowedPaths" placeholder="/content,/deals" />
            <div className="field-hint">Comma list. Empty = every route.</div>
          </div>
          <div className="field">
            <label htmlFor="dak-exp">Expiry date (optional)</label>
            <input id="dak-exp" name="expiresAt" type="date" />
          </div>
        </div>
        <button className="btn primary" type="submit" disabled={busy}>
          {busy ? "Generating…" : "Generate API key"}
        </button>
      </form>
    </div>
  );
}
