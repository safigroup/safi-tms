import "server-only";
import { CAPITAL_CATEGORIES } from "@/lib/trucks/costs";
import { earnedUsd, today } from "@/lib/format";
import { allRows, chunks } from "@/lib/reports/rows";
import { tripCollections, type Paid } from "@/lib/reports/collections";
import { busyDays, ROLLING, tripDays } from "@/lib/reports/detail";
import type { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import type { CompareCustomer, CompareMoney, CompareReport, CompareRoute, CompareTruck } from "@/lib/types";
import { CAN_SEE_SALARIES } from "@/lib/auth/permissions";

type Ctx = Extract<Awaited<ReturnType<typeof getAuthedOrgContext>>, { ok: true }>;

type Trip = {
  trip_id: string;
  trip_no: string;
  truck_id: string | null;
  fleet_no: string | null;
  horse_reg: string | null;
  trailer_reg: string | null;
  driver: string | null;
  route_id: string;
  route: string;
  origin: string;
  destination: string;
  target_days: number | null;
  customer_id: string;
  customer: string;
  actual_load_date: string;
  revenue_usd: number;
  extras_usd: number;
  cost_usd: number;
  days_running: number | null;
  actual_delivery_at: string | null;
  status: string;
  over_target: boolean | null;
  cost_entries: number | null;
};

// A trip of the period as the workbook lists it.
export type CompareTrip = Trip & Paid & { km: number | null; fuel_usd: number; fuel_liters: number; empty_return_usd: number };
export type CompareCost = { id: string; truck_id: string; category: string; description: string | null; currency: string; amount: number; amount_usd: number; incurred_on: string };

// Every truck, route and customer side by side over an optional period:
// what each earned and cost, what's been collected, and (for trucks) km
// and days with a load. Trips count in the period they loaded, truck costs
// on the day they were incurred, and buying a truck is left out of its
// profit -- the same rules as the truck report, so a truck's row here and
// its own report agree. Behind GET /api/reports/compare and the Excel
// workbook (GET /api/reports/export), which also gets the period's trips
// and truck costs; `truckId` narrows all of it to one truck.
export async function loadCompare(ctx: Ctx, from: string | null, to: string | null, truckId: string | null = null): Promise<{ error: string } | { report: CompareReport; trips: CompareTrip[]; costs: CompareCost[] }> {
  // Every trip, not just the period's: a truck's first day and the days a
  // trip loaded before the period kept it busy both reach outside it.
  const [trucksR, routesR, tripsR, costsR] = await Promise.all([
    allRows<CompareTruck["truck"] & { purchase_date: string | null }>((lo, hi) =>
      ctx.admin.from("trucks").select("id, fleet_no, horse_reg, trailer_reg, is_active, purchase_date").eq("org_id", ctx.orgId).order("fleet_no").order("id").range(lo, hi),
    ),
    allRows<{ id: string; name: string; origin: string | null; destination: string | null; distance_km: number | null; target_days: number | null }>((lo, hi) =>
      ctx.admin.from("routes").select("id, name, origin, destination, distance_km, target_days").eq("org_id", ctx.orgId).order("id").range(lo, hi),
    ),
    allRows<Trip>((lo, hi) =>
      ctx.admin
        .from("trip_board")
        .select("trip_id, trip_no, truck_id, fleet_no, horse_reg, trailer_reg, driver, route_id, route, origin, destination, target_days, customer_id, customer, actual_load_date, revenue_usd, extras_usd, cost_usd, days_running, actual_delivery_at, status, over_target, cost_entries")
        .eq("org_id", ctx.orgId)
        .not("actual_load_date", "is", null)
        .order("trip_id")
        .range(lo, hi),
    ),
    // Driver salaries only for those who see them (CAN_SEE_SALARIES).
    allRows<CompareCost>((lo, hi) => {
      let q = ctx.admin.from("truck_costs").select("id, truck_id, category, description, currency, amount, amount_usd, incurred_on").eq("org_id", ctx.orgId);
      if (!CAN_SEE_SALARIES.has(ctx.role)) q = q.neq("category", "driver_salary");
      return q.order("id").range(lo, hi);
    }),
  ]);
  const readError = trucksR.error ?? routesR.error ?? tripsR.error ?? costsR.error;
  if (readError) return { error: readError };

  const inRange = (d: string | null) => !!d && (!from || d >= from) && (!to || d <= to);
  // One truck's workbook: only its trips, so its routes and customers too.
  const trips = tripsR.rows.filter((t) => inRange(t.actual_load_date) && (!truckId || t.truck_id === truckId));
  const tripIds = trips.map((t) => t.trip_id);

  // Each trip's costs, for its fuel (dollars and litres) and what driving
  // back empty cost -- the truck report's per-trip facts.
  const [costBatches, collections] = await Promise.all([
    Promise.all(chunks(tripIds).map((ids) =>
      allRows<{ id: string; trip_id: string; category: string; amount_usd: number; liters: number | null; is_empty_return: boolean }>((lo, hi) =>
        ctx.admin.from("trip_costs").select("id, trip_id, category, amount_usd, liters, is_empty_return").eq("org_id", ctx.orgId).in("trip_id", ids).order("id").range(lo, hi),
      ),
    )),
    tripCollections(ctx.admin, ctx.orgId, tripIds),
  ]);
  const laterError = costBatches.find((b) => b.error)?.error ?? collections.error;
  if (laterError) return { error: laterError };

  const facts = new Map<string, { fuel_usd: number; fuel_liters: number; empty_return_usd: number }>();
  const emptyBack = new Set<string>();
  for (const r of costBatches.flatMap((b) => b.rows)) {
    const f = facts.get(r.trip_id) ?? { fuel_usd: 0, fuel_liters: 0, empty_return_usd: 0 };
    const usd = Number(r.amount_usd || 0);
    if (r.category === "fuel") {
      f.fuel_usd += usd;
      f.fuel_liters += Number(r.liters || 0);
    }
    if (r.is_empty_return) {
      f.empty_return_usd += usd;
      emptyBack.add(r.trip_id);
    }
    facts.set(r.trip_id, f);
  }
  const routeById = new Map(routesR.rows.map((r) => [r.id, r]));
  const routeKm = (id: string) => {
    const d = routeById.get(id)?.distance_km;
    return d && d > 0 ? Number(d) : null;
  };
  const paidOf = (t: Trip): Paid => collections.byTrip.get(t.trip_id) ?? { invoiced: 0, collected: 0, overdue: 0 };
  const money = (ts: Trip[]): CompareMoney => {
    const m = { trips: ts.length, revenue: 0, tripCosts: 0, invoiced: 0, collected: 0, overdue: 0 };
    for (const t of ts) {
      const p = paidOf(t);
      m.revenue += earnedUsd(t);
      m.tripCosts += Number(t.cost_usd || 0);
      m.invoiced += p.invoiced;
      m.collected += p.collected;
      m.overdue += p.overdue;
    }
    return m;
  };
  const group = (key: (t: Trip) => string | null) => {
    const groups = new Map<string, Trip[]>();
    for (const t of trips) {
      const k = key(t);
      if (k) groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    return groups;
  };

  const todayIso = today(ctx.timeZone);
  const byTruck = group((t) => t.truck_id);
  const trucks: CompareTruck[] = trucksR.rows
    .filter((truck) => !truckId || truck.id === truckId)
    .map((truck) => {
      const own = byTruck.get(truck.id) ?? [];
      const m = money(own);
      const owningCosts = costsR.rows
        .filter((c) => c.truck_id === truck.id && inRange(c.incurred_on) && !CAPITAL_CATEGORIES.has(c.category))
        .reduce((s, c) => s + Number(c.amount_usd || 0), 0);
      const kms = own.map((t) => {
        const d = routeKm(t.route_id);
        return d === null ? null : d * (emptyBack.has(t.trip_id) ? 2 : 1);
      });

      // Days from the truck's first day (its purchase date, or its first
      // trip or cost) to today at the latest, as in the truck report.
      const allTrips = tripsR.rows.filter((t) => t.truck_id === truck.id);
      const first = truck.purchase_date ?? [
        ...allTrips.map((t) => t.actual_load_date),
        ...costsR.rows.filter((c) => c.truck_id === truck.id).map((c) => c.incurred_on),
      ].sort()[0] ?? null;
      const lo = first && from && from > first ? from : first;
      const hi = to && to < todayIso ? to : todayIso;
      const span = lo && lo <= hi
        ? busyDays(allTrips.map((t) => ({ load: t.actual_load_date, days: tripDays(t).days })), lo, hi)
        : null;

      return {
        ...m,
        truck: { id: truck.id, fleet_no: truck.fleet_no, horse_reg: truck.horse_reg, trailer_reg: truck.trailer_reg, is_active: truck.is_active },
        owningCosts,
        profit: m.revenue - m.tripCosts - owningCosts,
        km: kms.reduce<number>((s, k) => s + (k ?? 0), 0),
        kmKnown: kms.every((k) => k !== null),
        daysOnTrip: span?.busy ?? null,
        days: span?.total ?? null,
        // The truck report's own checks (lib/reports/detail.ts).
        noCosts: own.filter((t) => Number(t.cost_entries || 0) === 0).length,
        noRevenue: own.filter((t) => Number(t.revenue_usd || 0) <= 0).length,
        running: own.filter((t) => ROLLING.includes(t.status)).length,
      };
    })
    .filter((r) => r.truck.is_active || r.trips > 0 || r.owningCosts > 0)
    .sort((a, b) => b.profit - a.profit);

  const routes: CompareRoute[] = [...group((t) => t.route_id)]
    .map(([id, ts]) => {
      const m = money(ts);
      const delivered = ts.map((t) => tripDays(t)).filter((d) => !d.running && d.days !== null);
      const route = routeById.get(id);
      return {
        ...m,
        id,
        name: route?.name ?? ts[0].route,
        origin: route?.origin ?? ts[0].origin,
        destination: route?.destination ?? ts[0].destination,
        km: routeKm(id),
        targetDays: route?.target_days ?? null,
        trucks: new Set(ts.map((t) => t.truck_id).filter(Boolean)).size,
        avgDays: delivered.length ? delivered.reduce((s, d) => s + d.days!, 0) / delivered.length : null,
        delivered: delivered.length,
        late: ts.filter((t) => t.over_target).length,
      };
    })
    .sort((a, b) => (b.revenue - b.tripCosts) - (a.revenue - a.tripCosts));

  const customers: CompareCustomer[] = [...group((t) => t.customer_id)]
    .map(([id, ts]) => ({ ...money(ts), id, name: ts[0].customer, late: ts.filter((t) => t.over_target).length }))
    .sort((a, b) => b.revenue - a.revenue);

  const report: CompareReport = {
    from,
    to,
    today: todayIso,
    trucks,
    routes,
    customers,
    tripsWithoutTruck: truckId ? 0 : trips.filter((t) => !t.truck_id).length,
    paymentRatesMissing: collections.missingRates,
    salariesHidden: !CAN_SEE_SALARIES.has(ctx.role),
  };

  // Each trip's km as counted (its route one way, twice with an empty
  // return; null when the route has no distance) and what it was paid.
  const tripsOut: CompareTrip[] = trips.map((t) => {
    const d = routeKm(t.route_id);
    return { ...t, km: d === null ? null : d * (emptyBack.has(t.trip_id) ? 2 : 1), ...paidOf(t), ...(facts.get(t.trip_id) ?? { fuel_usd: 0, fuel_liters: 0, empty_return_usd: 0 }) };
  });
  const costs = costsR.rows.filter((c) => inRange(c.incurred_on) && (!truckId || c.truck_id === truckId));
  return { report, trips: tripsOut, costs };

}
