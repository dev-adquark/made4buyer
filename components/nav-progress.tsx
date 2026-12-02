"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";

/** A navigation that is ready sooner than this never shows the bar: it appears only when the visitor actually waits. */
const SHOW_AFTER_MS = 250;

/**
 * Top progress bar: armed on the click, shown only if the next page is still not ready after 250 ms
 * (fast navigations, including every prefetched one, never flash it), and finished when the URL
 * changes. Same-page links, new-tab clicks, downloads and external links never arm it; a safety
 * timeout ends it if a navigation never completes. It is fixed-position, so it never shifts layout.
 */
function Bar() {
  const key = `${usePathname()}?${useSearchParams()}`;
  const [state, setState] = useState<"idle" | "run" | "done">("idle");
  const last = useRef(key);
  const timers = useRef<number[]>([]);
  const clear = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    clear();
    // Only a bar that was actually shown needs finishing; a navigation that beat the delay shows nothing.
    setState((s) => (s === "run" ? "done" : "idle"));
    timers.current.push(window.setTimeout(() => setState("idle"), 350));
  }, [key]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || !a.href || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return;
      clear();
      timers.current.push(window.setTimeout(() => setState("run"), SHOW_AFTER_MS));
      timers.current.push(window.setTimeout(() => setState("idle"), 15000));
    };
    document.addEventListener("click", onClick, true);
    const onPop = () => {
      clear();
      setState("idle");
    };
    window.addEventListener("popstate", onPop);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPop);
      clear();
    };
  }, []);

  return (
    <>
      <div className="nav-progress" data-state={state} aria-hidden="true" />
      <p className="visually-hidden" role="status">
        {state === "run" ? "Loading page" : ""}
      </p>
    </>
  );
}

export default function NavProgress() {
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}
