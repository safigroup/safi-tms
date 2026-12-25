import type { SupabaseClient } from "@supabase/supabase-js";
import { dayIn, validTimeZone } from "@/lib/format";
import { checkTimes, correctionPayload, tripMilestones, type HistoryEvent, type TimesTrip } from "./milestones";

// A step logged on the Board at an earlier time ("When? Earlier"): starting
// to load, departing, a border arrival or clearance, delivery, the POD
// coming in. The database functions log a step as happening now; the
// time is then corrected the same way Edit times does (correct_trip_times,
// with an edit-history row), so every check Edit times runs applies.
//
// checkLoggedAt runs first, against the trip as it would be with the step
// logged at that time, so a time that doesn't fit is refused before
// anything changes. applyLoggedAt runs after the step is logged.

export type LoggedStep =
  | { kind: "status"; to: "loading" | "in_transit" | "delivered" | "pod_received" }
  | { kind: "border"; type: "arrival" | "cleared"; location: string };

type Ctx = { admin: SupabaseClient; orgId: string; userId: string; timeZone: string };

// What the request asked for: no time (now), or a time and the browser's
// time zone (for messages). Undefined when it's malformed.
export function readLoggedAt(body: unknown): { at: string; timeZone: string } | null | undefined {
  const b = (body ?? {}) as { at?: unknown; timeZone?: unknown };
  if (b.at === undefined || b.at === null || b.at === "") return null;
  if (typeof b.at !== "string" || isNaN(Date.parse(b.at)) || !validTimeZone(b.timeZone)) return undefined;
  return { at: new Date(b.at).toISOString(), timeZone: b.timeZone };
}

async function load(ctx: Ctx, tripId: string) {
  const [trip, events] = await Promise.all([
    ctx.admin
      .from("trip_board")
      .select("status, borders, planned_load_date, actual_load_date, actual_delivery_at, pod_received_at")
      .eq("trip_id", tripId)
      .eq("org_id", ctx.orgId)
      .maybeSingle(),
    ctx.admin
      .from("trip_events")
      .select("id, event_type, location, occurred_at, from_status, to_status")
      .eq("trip_id", tripId)
      .eq("org_id", ctx.orgId),
  ]);
  if (!trip.data || events.error) return null;
  return { trip: trip.data as TimesTrip, events: (events.data ?? []) as HistoryEvent[] };
}

const NEW = "__new";

// The trip and its history with the step logged at `at`.
function withStep(trip: TimesTrip, events: HistoryEvent[], step: LoggedStep, at: string, companyTimeZone: string) {
  const day = dayIn(companyTimeZone);
  if (step.kind === "status") {
    return {
      trip: {
        ...trip,
        status: step.to,
        actual_load_date: step.to === "loading" ? day(at) : trip.actual_load_date,
        actual_delivery_at: step.to === "delivered" ? at : trip.actual_delivery_at,
        pod_received_at: step.to === "pod_received" ? at : trip.pod_received_at,
      },
      events: [...events, { id: NEW, event_type: "status_change", location: null, occurred_at: at, from_status: trip.status, to_status: step.to }],
    };
  }
  const arrival = step.type === "arrival";
  return {
    trip: { ...trip, status: arrival ? "at_border" : "in_transit" },
    events: [
      ...events,
      { id: NEW, event_type: arrival ? "border_arrival" : "border_cleared", location: step.location, occurred_at: at, from_status: null, to_status: null },
      { id: NEW + "s", event_type: "status_change", location: null, occurred_at: at, from_status: arrival ? "in_transit" : "at_border", to_status: arrival ? "at_border" : "in_transit" },
    ],
  };
}

const firstError = (errors: Record<string, string>) => Object.values(errors)[0] ?? null;

// Null when the time fits; otherwise why not, in words for the person.
export async function checkLoggedAt(ctx: Ctx, tripId: string, step: LoggedStep, at: string, timeZone: string): Promise<string | null> {
  const now = await load(ctx, tripId);
  if (!now) return "Couldn't read the trip's history to check the time.";
  const next = withStep(now.trip, now.events, step, at, ctx.timeZone);
  const ms = tripMilestones(next.trip, next.events);
  const m = ms.find((x) => x.eventId === NEW);
  if (!m) return "That step can't be given an earlier time here. Log it now, then use Edit times.";
  return firstError(checkTimes(ms, { [m.key]: at }, Date.now(), timeZone, ctx.timeZone));
}

// After the step is logged (at the current time): moves it to `at`. Null
// when done; otherwise a warning that the step is logged but kept its
// logged time.
export async function applyLoggedAt(ctx: Ctx, tripId: string, step: LoggedStep, at: string, timeZone: string): Promise<string | null> {
  const fail = (why: string) => `Logged, but at the time it was entered: ${why} Correct it with Edit times.`;
  const now = await load(ctx, tripId);
  if (!now) return fail("the trip's history couldn't be read.");
  // The step just logged: the newest history entry of its kind.
  const match = (e: HistoryEvent) =>
    step.kind === "status"
      ? e.event_type === "status_change" && e.to_status === step.to
      : e.event_type === (step.type === "arrival" ? "border_arrival" : "border_cleared") && e.location === step.location;
  const logged = now.events.filter(match).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  const ms = tripMilestones(now.trip, now.events);
  const m = logged ? ms.find((x) => x.eventId === logged.id) : undefined;
  if (!m) return fail("the step couldn't be found in the history.");
  const edits: Record<string, string> = { [m.key]: at };
  // Loading on an earlier day: the load date is that day.
  if (step.kind === "status" && step.to === "loading") edits.load = dayIn(ctx.timeZone)(at);
  const why = firstError(checkTimes(ms, edits, Date.now(), timeZone, ctx.timeZone));
  if (why) return fail(why);
  const payload = correctionPayload(ms, edits, ctx.timeZone);
  if (!payload.audit.length) return null;
  const { error } = await ctx.admin.rpc("correct_trip_times", {
    p_trip: tripId,
    p_org: ctx.orgId,
    p_user: ctx.userId,
    p_changes: payload,
  });
  return error ? fail(error.message + ".") : null;
}
