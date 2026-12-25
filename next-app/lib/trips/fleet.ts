import type { BoardTrip, BootstrapPayload, TripStatus } from "@/lib/types";

// Which trucks and drivers are already on a trip, for allocating one and
// for the New trip pop-up's truck cards.

// A trip holds its truck and driver from allocation until delivery.
export const COMMITTED = new Set<TripStatus>(["allocated", "loading", "in_transit", "at_border"]);

// Which trips each truck and driver is already on.
export function commitments(board: BoardTrip[], exceptTripId?: string) {
  const trucks = new Map<string, BoardTrip[]>();
  const drivers = new Map<string, BoardTrip[]>();
  for (const t of board) {
    if (t.trip_id === exceptTripId || !COMMITTED.has(t.status)) continue;
    if (t.truck_id) trucks.set(t.truck_id, [...(trucks.get(t.truck_id) ?? []), t]);
    if (t.driver_id) drivers.set(t.driver_id, [...(drivers.get(t.driver_id) ?? []), t]);
  }
  return { trucks, drivers };
}

// "DEMO-2026-0059 (at border), …", for a warning that a truck or driver is taken.
export const onTrips = (trips: BoardTrip[]) => trips.map((t) => `${t.trip_no} (${t.status.replace(/_/g, " ")})`).join(", ");

// The driver on a truck's latest trip, if they're still active.
export function usualDriver(data: BootstrapPayload, truckId: string) {
  const last = data.board
    .filter((t) => t.truck_id === truckId && t.driver_id)
    .sort((a, b) => b.trip_no.localeCompare(a.trip_no, undefined, { numeric: true }))[0];
  return last && data.drivers.some((d) => d.id === last.driver_id && d.is_active !== false) ? last.driver_id : null;
}

// Where a truck stands for a new job: free, or on a trip -- and when that
// trip is due to deliver, the soonest it's likely free again.
export type TruckStanding =
  | { kind: "free" }
  | { kind: "busy"; trips: BoardTrip[]; freeAround: string | null };

export function truckStanding(truckId: string, busy: ReturnType<typeof commitments>): TruckStanding {
  const trips = busy.trucks.get(truckId);
  if (!trips?.length) return { kind: "free" };
  // The trip that ends last decides when it's back.
  const etas = trips.map((t) => t.planned_eta).filter((d): d is string => !!d).sort();
  return { kind: "busy", trips, freeAround: etas.length === trips.length ? etas[etas.length - 1] : null };
}
