"use client";

import { useEffect } from "react";

/** Marks the masthead compact once the page has scrolled (one passive listener, no re-renders). */
export default function MastheadState() {
  useEffect(() => {
    const head = document.querySelector<HTMLElement>(".masthead");
    if (!head) return;
    let raf = 0;
    // Two thresholds (48 down, 24 up): a scroll position hovering around one value never flips it back and forth.
    const update = () => {
      raf = 0;
      const y = window.scrollY;
      const compact = head.dataset.compact === "true" ? y > 24 : y > 48;
      head.dataset.compact = String(compact);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  return null;
}
