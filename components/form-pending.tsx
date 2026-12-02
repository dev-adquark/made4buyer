"use client";

import { useEffect } from "react";

/** A form that answers sooner than this never shows a busy button: the state appears only when the visitor waits. */
const BUSY_AFTER_MS = 250;

/**
 * Pending state for every form that leaves the page for the server (site search, in-category search, admin
 * mutations, login): further submits are blocked at once, and if the answer takes longer than 250 ms the
 * submitting button turns busy (aria-busy + spinner, the label stays, so nothing moves). Forms handled in
 * the browser (they call preventDefault), new-tab and download forms never start it. Cleared when the page
 * is restored from the back/forward cache.
 */
export default function FormPending() {
  useEffect(() => {
    const clear = (form: HTMLFormElement) => {
      delete form.dataset.pending;
      form.querySelectorAll("[aria-busy]").forEach((b) => b.removeAttribute("aria-busy"));
    };
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (e.defaultPrevented || form.target === "_blank" || form.hasAttribute("data-no-pending")) return;
      if (form.dataset.pending === "1") {
        e.preventDefault();
        return;
      }
      form.dataset.pending = "1";
      const btn = (e.submitter as HTMLButtonElement | null) ?? form.querySelector<HTMLButtonElement>("button[type=submit]");
      const busy = window.setTimeout(() => btn?.setAttribute("aria-busy", "true"), BUSY_AFTER_MS);
      // Downloads/new tabs don't navigate away: release after a while.
      window.setTimeout(() => {
        window.clearTimeout(busy);
        clear(form);
      }, 60_000);
    };
    document.addEventListener("submit", onSubmit);
    const onShow = () => document.querySelectorAll<HTMLFormElement>("form[data-pending]").forEach(clear);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);
  return null;
}
