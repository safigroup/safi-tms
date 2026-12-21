import { dayIn } from "@/lib/format";
import { t, type PrintLang } from "@/lib/print/translations";
import { borderCrossings, samePlace } from "./timeline";
import type { BoardTrip, TripCost, TripEvent } from "@/lib/types";

// A trip's costs grouped two ways for the Cost docket: by the day they were
// paid, and by where on the route they were paid -- each stretch of road
// between borders, the time at each border, and the drive back empty:
//
//   Dar es Salaam → Tunduma · At Tunduma / Nakonde · Nakonde → Kasumbalesa
//   · At Kasumbalesa · Kasumbalesa → Lubumbashi · Driving back empty
//
// Where a cost goes, in order:
//   1. Logged as an empty return: the drive back.
//   2. Its location names one border on the route (either side, "Tunduma"
//      or "Nakonde"): at that border. One that names the loading point or
//      the destination: the first or last stretch.
//   3. Otherwise its date, against the border times in the trip's history.
//      Before the day it reached a border: the road to it. Between the day
//      it arrived and the day it cleared: at the border. On the day it
//      arrived or cleared, border paperwork (fees, clearing, duty, permits)
//      counts as at the border and anything else as on the road.
//   4. Left over (no border times logged where they'd be needed, and no
//      place it names): not placed, and the docket says why.
// Pure functions, so the rules can be checked on their own.

export type LegKind = "road" | "border" | "return" | "unplaced";

export type Leg = {
  key: string;
  kind: LegKind;
  title: string;
  // The places behind the title: a stretch's two ends, or the border.
  from?: string;
  to?: string;
  place?: string;
  // For a border: when the truck arrived and cleared (ISO), when logged.
  arrivedAt?: string | null;
  clearedAt?: string | null;
  // For a stretch of road: the days it began and ended, when known.
  fromDay?: string | null;
  toDay?: string | null;
};

export type PlacedBy = "return" | "location" | "date" | "none";

export type LegGroup = { leg: Leg; costs: { cost: TripCost; by: PlacedBy }[]; totalUsd: number };

// Paperwork done at a border, and its penalties (a late exit): on the day
// a truck arrives or clears, these count as at the border; fuel, food,
// tolls and the like as on the road.
const BORDER_WORK = new Set(["border_fees", "customs_duty", "clearing_agent", "permits", "penalties"]);

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
// "Dar es Salaam, TZ" -> "Dar es Salaam".
const town = (s: string | null | undefined) => (s ?? "").split(",")[0].trim();
// "Tunduma / Nakonde" -> ["Tunduma", "Nakonde"]: the side a truck arrives
// at, then the side it leaves from.
const sides = (border: string) => border.split("/").map((p) => p.trim()).filter(Boolean);
// Whether a typed location names a place: the whole name, as words.
function names(location: string, place: string) {
  const l = norm(location);
  const p = norm(place);
  if (!p) return false;
  return l === p || new RegExp(`(^|[^a-z0-9])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(l);
}

type Border = { name: string; arrive: string; leave: string; arrivedAt: string | null; clearedAt: string | null };

// The trip's borders in route order, each with its logged crossing.
function bordersOf(trip: BoardTrip, events: Pick<TripEvent, "event_type" | "location" | "occurred_at">[]): Border[] {
  const crossings = borderCrossings(events);
  const used = new Set<number>();
  return (trip.borders ?? []).filter(Boolean).map((name) => {
    const i = crossings.findIndex((c, k) => !used.has(k) && samePlace(c.location, name));
    if (i >= 0) used.add(i);
    const c = i >= 0 ? crossings[i] : null;
    const [arrive, ...rest] = sides(name);
    return { name, arrive: arrive ?? name, leave: rest.at(-1) ?? arrive ?? name, arrivedAt: c?.arrivedAt ?? c?.clearedAt ?? null, clearedAt: c?.clearedAt ?? c?.arrivedAt ?? null };
  });
}

export function routeLegs(trip: BoardTrip, events: Pick<TripEvent, "event_type" | "location" | "occurred_at" | "to_status" | "from_status">[], timeZone: string): Leg[] {
  const day = dayIn(timeZone);
  const borders = bordersOf(trip, events);
  const origin = town(trip.origin) || "Loading point";
  const destination = town(trip.destination) || "Destination";
  const departed = [...events].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).find((e) => e.event_type === "status_change" && e.to_status === "in_transit");
  const delivered = trip.actual_delivery_at;
  const legs: Leg[] = [];
  for (let i = 0; i <= borders.length; i++) {
    const prev = borders[i - 1];
    const next = borders[i];
    // From the side of the last border the truck left by, to the side of
    // the next one it arrives at; where the far side is the town itself
    // (Rubavu / Goma, delivering in Goma), from the near side instead.
    const to = next ? next.arrive : destination;
    const from = prev ? (samePlace(prev.leave, to) ? prev.arrive : prev.leave) : origin;
    legs.push({
      key: `road${i}`,
      kind: "road",
      title: `${from} → ${to}`,
      from,
      to,
      fromDay: prev ? (prev.clearedAt ? day(prev.clearedAt) : null) : departed ? day(departed.occurred_at) : trip.actual_load_date,
      toDay: next ? (next.arrivedAt ? day(next.arrivedAt) : null) : delivered ? day(delivered) : null,
    });
    if (next) legs.push({ key: `border${i}`, kind: "border", title: `At ${next.name}`, place: next.name, arrivedAt: next.arrivedAt, clearedAt: next.clearedAt });
  }
  return legs;
}

// Where one cost goes, by the rules above.
export function placeCost(
  cost: Pick<TripCost, "incurred_on" | "location" | "category" | "is_empty_return">,
  trip: BoardTrip,
  events: Pick<TripEvent, "event_type" | "location" | "occurred_at">[],
  timeZone: string,
): { key: string; by: PlacedBy } {
  if (cost.is_empty_return) return { key: "return", by: "return" };
  const borders = bordersOf(trip, events);
  const last = borders.length;

  // 2. The place it names, when it names exactly one place on the route.
  if (cost.location?.trim()) {
    const loc = cost.location;
    const hits: string[] = [];
    borders.forEach((b, i) => { if (sides(b.name).some((s) => names(loc, s)) || names(loc, b.name)) hits.push(`border${i}`); });
    if (names(loc, town(trip.origin))) hits.push("road0");
    if (names(loc, town(trip.destination))) hits.push(`road${last}`);
    if (hits.length === 1) return { key: hits[0], by: "location" };
  }

  // 3. Its date against the border times.
  if (!last) return { key: "road0", by: "date" };
  const day = dayIn(timeZone);
  const d = cost.incurred_on;
  const work = BORDER_WORK.has(cost.category);
  for (let i = 0; i < last; i++) {
    const b = borders[i];
    if (!b.arrivedAt) {
      // Not logged at this border. If nothing later is logged either and the
      // trip hasn't been delivered, it simply hasn't got there yet: the road
      // to it. Otherwise there's no telling which side of it the cost was.
      const laterLogged = borders.slice(i + 1).some((x) => x.arrivedAt);
      return laterLogged || trip.actual_delivery_at ? { key: "unplaced", by: "none" } : { key: `road${i}`, by: "date" };
    }
    const arrived = day(b.arrivedAt);
    const cleared = day(b.clearedAt ?? b.arrivedAt);
    if (d < arrived || (d === arrived && !work && d < cleared)) return { key: `road${i}`, by: "date" };
    if (d === arrived && !work && d === cleared) {
      // Arrived and cleared the same day: paperwork at the border, the
      // rest on the road to it (it hadn't cleared yet when it got there).
      return { key: `road${i}`, by: "date" };
    }
    if (d < cleared || (d === cleared && work)) return { key: `border${i}`, by: "date" };
    // after the clearance day, or on it and not paperwork: further along
  }
  return { key: `road${last}`, by: "date" };
}

// Every cost of a trip under the stretch of route it was paid on, in route
// order; the drive back and anything not placed come last. Empty groups
// are kept for the road and borders, so the route reads end to end.
export function costsByLeg(trip: BoardTrip, costs: TripCost[], events: Pick<TripEvent, "event_type" | "location" | "occurred_at" | "to_status" | "from_status">[], timeZone: string): LegGroup[] {
  const legs = routeLegs(trip, events, timeZone);
  const groups = new Map<string, LegGroup>(legs.map((leg) => [leg.key, { leg, costs: [], totalUsd: 0 }]));
  const extra: Record<"return" | "unplaced", Leg> = {
    return: { key: "return", kind: "return", title: "Driving back empty" },
    unplaced: { key: "unplaced", kind: "unplaced", title: "Not placed on the route" },
  };
  const chrono = [...costs].sort((a, b) => a.incurred_on.localeCompare(b.incurred_on) || a.id.localeCompare(b.id));
  for (const cost of chrono) {
    const { key, by } = placeCost(cost, trip, events, timeZone);
    if (!groups.has(key)) groups.set(key, { leg: extra[key as "return" | "unplaced"], costs: [], totalUsd: 0 });
    const g = groups.get(key)!;
    g.costs.push({ cost, by });
    g.totalUsd += Number(cost.amount_usd || 0);
  }
  const order = [...legs.map((l) => l.key), "return", "unplaced"];
  return order.map((k) => groups.get(k)).filter((g): g is LegGroup => !!g);
}

// A stretch's heading in a printout's or workbook's language: the place
// names as they are, the words around them translated.
export function legTitle(leg: Leg, lang: PrintLang) {
  if (leg.kind === "road") return `${leg.from ?? ""} → ${leg.to ?? ""}`;
  if (leg.kind === "border") return `${t(lang, "at_place")} ${leg.place ?? ""}`;
  return t(lang, leg.kind === "return" ? "back_empty" : "not_placed");
}

export type CategoryGroup = {
  category: string;
  costs: TripCost[];
  totalUsd: number;
  // Fuel: the litres logged, and what the costs that logged them came to,
  // for a price per litre (costs without litres are left out of it).
  liters: number;
  litersUsd: number;
};

// Every cost under its type (fuel, border fees, ...), the biggest total
// first; each type's costs oldest first, as they were paid.
export function costsByCategory(costs: TripCost[]): CategoryGroup[] {
  const groups = new Map<string, CategoryGroup>();
  for (const cost of [...costs].sort((a, b) => a.incurred_on.localeCompare(b.incurred_on) || a.id.localeCompare(b.id))) {
    const g = groups.get(cost.category) ?? { category: cost.category, costs: [], totalUsd: 0, liters: 0, litersUsd: 0 };
    const usd = Number(cost.amount_usd || 0);
    g.costs.push(cost);
    g.totalUsd += usd;
    if (cost.liters && Number(cost.liters) > 0) {
      g.liters += Number(cost.liters);
      g.litersUsd += usd;
    }
    groups.set(cost.category, g);
  }
  return [...groups.values()].sort((a, b) => b.totalUsd - a.totalUsd || a.category.localeCompare(b.category));
}

export type DayGroup = { day: string; costs: TripCost[]; totalUsd: number };

// Every cost under the day it was paid, oldest first: the trip as it went.
export function costsByDay(costs: TripCost[]): DayGroup[] {
  const days = new Map<string, DayGroup>();
  for (const cost of [...costs].sort((a, b) => a.incurred_on.localeCompare(b.incurred_on) || a.id.localeCompare(b.id))) {
    const g = days.get(cost.incurred_on) ?? { day: cost.incurred_on, costs: [], totalUsd: 0 };
    g.costs.push(cost);
    g.totalUsd += Number(cost.amount_usd || 0);
    days.set(cost.incurred_on, g);
  }
  return [...days.values()];
}
