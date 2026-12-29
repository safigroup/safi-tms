"use client";

import { useEffect } from "react";

// Counts this visit to a tracking page, once a day in this browser (POST
// /api/track-views), so the company can see the link was opened. Nothing
// about the visitor is sent: just which link.
export function TrackViewCounter({ token }: { token: string }) {
  useEffect(() => {
    const key = `safi:tv:${token}:${new Date().toISOString().slice(0, 10)}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      // storage blocked: count it anyway
    }
    const body = JSON.stringify({ token });
    if (!navigator.sendBeacon?.("/api/track-views", new Blob([body], { type: "application/json" }))) {
      fetch("/api/track-views", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
  }, [token]);
  return null;
}
