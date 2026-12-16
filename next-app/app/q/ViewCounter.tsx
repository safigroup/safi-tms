"use client";

import { useEffect } from "react";

// Counts this visit to a quote page, once a page a day in this browser
// (POST /api/quote-views). Nothing is shown, and nothing about the visitor
// is sent: just which page.
export function ViewCounter({ page, route }: { page: string; route?: string }) {
  useEffect(() => {
    const key = `safi:qv:${page}:${route ?? ""}:${new Date().toISOString().slice(0, 10)}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      // storage blocked: count it anyway
    }
    const body = JSON.stringify({ page, route: route ?? null });
    if (!navigator.sendBeacon?.("/api/quote-views", new Blob([body], { type: "application/json" }))) {
      fetch("/api/quote-views", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
  }, [page, route]);
  return null;
}
