import { dayLabel } from "@/lib/reports/periods";
import { dayIn } from "@/lib/format";
import type { BillingWork } from "@/lib/billing/work";
import type { BoardTrip, BootstrapPayload } from "@/lib/types";
import { placeName, samePlace } from "./timeline";

// What a trip needs next, as the Board's table, stage cards and trip panel
// say it. The panel works out the exact border from the trip's history;
// this goes on what the list has (the latest border logged).

export type NextTone = "go" | "warn" | "bill" | "plain" | "done";

export type NextStep = {
  // Short, for the table and cards: "Depart", "Add POD", "Raise invoice".
  label: string;
  tone: NextTone;
  // A line under it, when there's more to say.
  hint: string | null;
};

// Papers that matter at each stage. Before loading none are due; the POD
// is flagged on its own ("Add POD") once the truck has delivered.
const ROLLING = new Set(["loading", "in_transit", "at_border", "delivered", "pod_received"]);

export function papersDue(trip: BoardTrip, pending: Map<string, string[]>): string[] {
  if (!ROLLING.has(trip.status)) return [];
  return (pending.get(trip.trip_id) ?? []).filter((d) => d !== "pod");
}

export function pendingByTrip(data: BootstrapPayload): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const d of data.pendingDocs ?? []) by.set(d.trip_id, [...(by.get(d.trip_id) ?? []), d.doc_type]);
  return by;
}

// The border the truck is heading for, going by the latest one logged.
export function borderAhead(trip: BoardTrip): string | null {
  const borders = trip.borders ?? [];
  if (!borders.length) return null;
  if (!trip.last_border) return borders[0];
  const i = borders.findIndex((b) => samePlace(b, trip.last_border));
  return i < 0 ? borders[0] : borders[i + 1] ?? null;
}

// How a trip stands with Billing, for those past delivery.
export type BillingState =
  | { kind: "raise"; href: string; due: string }
  | { kind: "period"; href: string; label: string }
  | { kind: "period-later" }
  | { kind: "nothing" };

export function billingState(trip: BoardTrip, work: BillingWork): BillingState {
  const row = work.ready.find((r) => r.raiseKey === `t:${trip.trip_id}`);
  if (row) return { kind: "raise", href: `/billing?trip=${trip.trip_id}`, due: row.due.join(", ") };
  const pc = work.periodic.find((c) => c.trips.some((t) => t.trip_id === trip.trip_id));
  if (pc) {
    if (pc.duePeriod && pc.due.some((t) => t.trip_id === trip.trip_id)) {
      return { kind: "period", href: `/billing?customer=${trip.customer_id}`, label: `${pc.cycle === "monthly" ? "monthly" : "bi-weekly"} invoice` };
    }
    return { kind: "period-later" };
  }
  return { kind: "nothing" };
}

export function nextStep(trip: BoardTrip, work: BillingWork): NextStep {
  switch (trip.status) {
    case "draft":
      return { label: "Allocate a truck", tone: "go", hint: null };
    case "allocated":
      return { label: "Start loading", tone: "go", hint: null };
    case "loading":
      return { label: "Depart", tone: "go", hint: null };
    case "in_transit": {
      const b = borderAhead(trip);
      return b
        ? { label: `Arrive ${placeName(b)}`, tone: "plain", hint: trip.last_border ? `cleared ${placeName(trip.last_border)}` : null }
        : { label: "Mark delivered", tone: "go", hint: null };
    }
    case "at_border":
      return { label: `Clear ${placeName(trip.last_border ?? "the border")}`, tone: "go", hint: null };
    case "delivered":
      return trip.pod_in_hand
        ? { label: "Raise invoice", tone: "bill", hint: null }
        : { label: "Add POD", tone: "warn", hint: null };
    case "pod_received": {
      const s = billingState(trip, work);
      if (s.kind === "raise") return { label: "Raise invoice", tone: "bill", hint: s.due || null };
      if (s.kind === "period") return { label: "Raise invoice", tone: "bill", hint: `on the ${s.label}` };
      if (s.kind === "period-later") return { label: "On the next period invoice", tone: "plain", hint: null };
      return { label: "Mark invoiced", tone: "plain", hint: "nothing left to raise" };
    }
    case "invoiced":
      return { label: "Close trip", tone: "done", hint: null };
    default:
      return { label: "—", tone: "plain", hint: null };
  }
}

// Where the trip is, in a few words: "At Kasumbalesa", "Loading since
// 3 Dec", "Delivered 20 Dec". `since` is how long at a border.
export function whereNow(trip: BoardTrip, timeZone: string): string {
  const day = dayIn(timeZone);
  const d = (iso: string) => dayLabel(iso.length === 10 ? iso : day(iso), false);
  switch (trip.status) {
    case "draft":
    case "allocated":
      return trip.planned_load_date ? `Loads ${d(trip.planned_load_date)}` : "Not loaded yet";
    case "loading":
      return trip.actual_load_date ? `Loading since ${d(trip.actual_load_date)}` : "Loading";
    case "in_transit":
      return trip.last_border ? `Past ${placeName(trip.last_border)}` : trip.actual_load_date ? `Left ${d(trip.actual_load_date)}` : "On the road";
    case "at_border":
      return `At ${placeName(trip.last_border ?? "the border")}`;
    default:
      return trip.actual_delivery_at ? `Delivered ${d(trip.actual_delivery_at)}` : "Delivered";
  }
}

// How the trip is doing against its route's usual time: "6 days late",
// "day 4 of 12". Null when it isn't running.
export function timingLabel(trip: BoardTrip): { text: string; late: boolean } | null {
  if (!["loading", "in_transit", "at_border"].includes(trip.status) || trip.days_running == null) return null;
  if (trip.over_target && trip.target_days != null) {
    const n = trip.days_running - trip.target_days;
    return { text: `${n} day${n === 1 ? "" : "s"} late`, late: true };
  }
  return { text: `Day ${trip.days_running}${trip.target_days ? ` of ${trip.target_days}` : ""}`, late: false };
}
