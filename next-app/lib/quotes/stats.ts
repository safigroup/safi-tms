// What a route's public page says about time on the road, worked out from
// the company's own trips: how many days a delivered trip usually takes
// (the middle half of them, "usually 12-15 days"), and the usual time at
// each border (the median from arrival to clearance). A figure is only
// published once enough trips stand behind it, so one slow trip never
// becomes the headline and a new route shows nothing rather than a guess.
// Pure functions, so the rules can be checked on their own.
import { borderCrossings, samePlace } from "@/lib/trips/timeline";

export const MIN_TRIPS = 5;

export type StatTrip = {
  trip_id: string;
  route_id: string;
  actual_load_date: string | null;
  // The day it was delivered on the company's calendar; null if it hasn't been.
  delivered_on: string | null;
};

export type StatEvent = { trip_id: string; event_type: string; location: string | null; occurred_at: string };

export type RouteStats = {
  // Delivered trips behind the transit figure.
  trips: number;
  // Days from loading to delivery: the 25th and 75th percentile.
  daysLow: number;
  daysHigh: number;
  // The route's borders in order, each with its usual wait when enough
  // crossings were logged (null otherwise).
  borders: { name: string; hours: number | null; crossings: number }[];
} | null;

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

// The value below which a share `p` of the sorted list falls (nearest rank).
function percentile(sorted: number[], p: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i];
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function routeStats(borders: string[], trips: StatTrip[], events: StatEvent[]): RouteStats {
  const days = trips
    .filter((t) => t.actual_load_date && t.delivered_on && t.delivered_on >= t.actual_load_date)
    .map((t) => dayDiff(t.actual_load_date!, t.delivered_on!))
    .sort((a, b) => a - b);
  if (days.length < MIN_TRIPS) return null;

  const ids = new Set(trips.map((t) => t.trip_id));
  const byTrip = new Map<string, StatEvent[]>();
  for (const e of events) {
    if (!ids.has(e.trip_id) || !e.event_type.startsWith("border_")) continue;
    byTrip.set(e.trip_id, [...(byTrip.get(e.trip_id) ?? []), e]);
  }
  const waits = new Map<string, number[]>(borders.map((b) => [b, []]));
  for (const list of byTrip.values()) {
    for (const c of borderCrossings(list)) {
      if (!c.arrivedAt || !c.clearedAt) continue;
      const border = borders.find((b) => samePlace(b, c.location));
      const hours = (Date.parse(c.clearedAt) - Date.parse(c.arrivedAt)) / 3_600_000;
      if (border && hours >= 0) waits.get(border)!.push(hours);
    }
  }

  return {
    trips: days.length,
    daysLow: Math.max(1, percentile(days, 0.25)),
    daysHigh: Math.max(1, percentile(days, 0.75)),
    borders: borders.map((name) => {
      const w = waits.get(name) ?? [];
      return { name, crossings: w.length, hours: w.length >= MIN_TRIPS ? median(w) : null };
    }),
  };
}

// "dar-es-salaam-lubumbashi": a route's address on its quote page, from
// its two ends' town names ("Dar es Salaam, TZ" -> "dar-es-salaam").
export function routeSlug(origin: string, destination: string): string {
  const part = (s: string) => s.split(",")[0]
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return [part(origin), part(destination)].filter(Boolean).join("-").slice(0, 120) || "route";
}
