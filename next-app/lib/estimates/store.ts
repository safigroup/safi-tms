import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "@/lib/reports/rows";
import { busyDays } from "@/lib/reports/detail";
import { CAPITAL_CATEGORIES } from "@/lib/trucks/costs";
import { estimateRoutes, truckFuelUse, type ModelInput, type OwningRate, type RouteEstimate, type SavedEstimate } from "@/lib/estimates/model";

// Gathers one company's data for the route-estimate model
// (lib/estimates/model.ts), runs it, and saves the day's estimate for every
// route in route_estimates -- once a day from /api/cron/route-estimates,
// and whenever someone asks for it again (a fuel price entered, "work it
// out again"). Saving again on the same day replaces that day's row.

// Trips whose costs are all in: delivered or later.
const DONE = ["delivered", "pod_received", "invoiced", "closed"];
// Official prices this far back are enough to find the newest of each
// regulator's (they're monthly).
const OFFICIAL_LOOKBACK_DAYS = 200;
// Owning costs are averaged over this many full months (salaries are paid
// at the month's end, so the month under way is left out).
const OWNING_MONTHS = 12;

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

// Paid once a year for the year ahead: spread over the 12 months they cover.
const ANNUAL = new Set(["insurance", "licensing"]);

// What the company's owning costs (truck costs that run the trucks, not buy
// them) came to a day a truck was on a trip, over the last 12 full months
// -- or since the first owning cost, if that's later. A salary counts in
// the month it pays for, insurance and licences over the year they cover,
// the rest on the day they were paid; costs are valued at today's
// exchange rate.
function owningRate(
  costs: { truck_id: string; category: string; amount: number; currency: string; amount_usd: number; incurred_on: string; salary_month: string | null }[],
  trips: { truck_id: string | null; actual_load_date: string | null; days_running: number | null }[],
  ratesToUsd: Record<string, number>,
  today: string,
): OwningRate | null {
  const to = addDays(today.slice(0, 8) + "01", -1);
  const monthsBack = new Date(Date.parse(to.slice(0, 8) + "01T00:00:00Z"));
  monthsBack.setUTCMonth(monthsBack.getUTCMonth() - (OWNING_MONTHS - 1));
  const dated = costs
    .filter((c) => !CAPITAL_CATEGORIES.has(c.category))
    .map((c) => ({ ...c, on: c.category === "driver_salary" && c.salary_month ? c.salary_month : c.incurred_on }));
  const first = dated.map((c) => c.on).sort()[0];
  if (!first) return null;
  const from = [monthsBack.toISOString().slice(0, 10), first].sort()[1];
  if (from > to) return null;
  // the part of each cost that falls in the window
  const dayNo = (iso: string) => Math.round(Date.parse(iso + "T00:00:00Z") / 86_400_000);
  const inWindow = dated
    .map((c) => {
      if (!ANNUAL.has(c.category)) return { ...c, part: c.on >= from && c.on <= to ? 1 : 0 };
      const lo = Math.max(dayNo(c.on), dayNo(from));
      const hi = Math.min(dayNo(c.on) + 364, dayNo(to));
      return { ...c, part: hi >= lo ? (hi - lo + 1) / 365 : 0 };
    })
    .filter((c) => c.part > 0);
  if (!inWindow.length) return null;

  const byTruck = new Map<string, { load: string | null; days: number | null }[]>();
  for (const t of trips) if (t.truck_id) byTruck.set(t.truck_id, [...(byTruck.get(t.truck_id) ?? []), { load: t.actual_load_date, days: t.days_running === null ? null : Number(t.days_running) }]);
  let tripDays = 0;
  let trucks = 0;
  for (const spans of byTruck.values()) {
    const { busy } = busyDays(spans, from, to);
    if (busy > 0) trucks++;
    tripDays += busy;
  }
  if (!tripDays) return null;

  const byCat: Record<string, number> = {};
  for (const c of inWindow) {
    const r = c.currency === "USD" ? 1 : ratesToUsd[c.currency];
    byCat[c.category] = (byCat[c.category] ?? 0) + c.part * (r !== undefined ? Number(c.amount) * r : Number(c.amount_usd));
  }
  const totalUsd = Object.values(byCat).reduce((a, b) => a + b, 0);
  return {
    from,
    to,
    totalUsd: Math.round(totalUsd * 100) / 100,
    tripDays,
    trucks,
    perDayByCategory: Object.fromEntries(Object.entries(byCat).map(([k, v]) => [k, v / tripDays])),
  };
}

export type { SavedEstimate };

export async function loadModelInput(admin: SupabaseClient, orgId: string, today: string): Promise<{ input: ModelInput; error: string | null }> {
  const officialSince = new Date(Date.parse(today + "T00:00:00Z") - OFFICIAL_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  type FuelRow = { country: string; place: string | null; price: number; currency: string; effective_on: string; source: string };
  const owningSince = addDays(today.slice(0, 8) + "01", -(OWNING_MONTHS + 3) * 31);
  const [routes, trips, costs, fx, fuel, official, settings, overrides, board, truckCosts] = await Promise.all([
    admin.from("routes").select("id, name, distance_km, borders, target_days").eq("org_id", orgId),
    allRows<{ id: string; route_id: string; borders: string[] | null; revenue_amount: number | null; tonnage: number | null; volume_cbm: number | null; truck_id: string | null; actual_load_date: string | null }>((lo, hi) =>
      admin.from("trips").select("id, route_id, borders, revenue_amount, tonnage, volume_cbm, truck_id, actual_load_date").eq("org_id", orgId).in("status", DONE).order("id").range(lo, hi),
    ),
    allRows<{ trip_id: string; category: string; amount: number; currency: string; amount_usd: number; liters: number | null; price_per_liter: number | null; location: string | null; incurred_on: string; trips: { status: string }[] }>((lo, hi) =>
      admin
        .from("trip_costs")
        .select("trip_id, category, amount, currency, amount_usd, liters, price_per_liter, location, incurred_on, trips!inner(status)")
        .eq("org_id", orgId)
        .in("trips.status", DONE)
        .order("id")
        .range(lo, hi),
    ),
    admin.from("fx_rates").select("currency, rate_to_usd, effective_on").eq("org_id", orgId).order("effective_on", { ascending: false }),
    // the company's own prices, and the recent official ones shared by all
    // (a price per town: a few hundred a month)
    admin.from("fuel_prices").select("country, place, price, currency, effective_on, source").eq("org_id", orgId),
    allRows<FuelRow>((lo, hi) =>
      admin.from("fuel_prices").select("country, place, price, currency, effective_on, source").is("org_id", null).gte("effective_on", officialSince).order("id").range(lo, hi),
    ),
    admin.from("estimate_settings").select("km_per_litre").eq("org_id", orgId).maybeSingle(),
    admin.from("route_cost_templates").select("route_id, category, amount, basis").eq("org_id", orgId),
    // every trip but cancelled ones, for how long trips take and the days
    // trucks were on the road (trip_board counts days in the company's time zone)
    allRows<{ trip_id: string; truck_id: string | null; status: string; actual_load_date: string | null; actual_delivery_at: string | null; days_running: number | null }>((lo, hi) =>
      admin.from("trip_board").select("trip_id, truck_id, status, actual_load_date, actual_delivery_at, days_running").eq("org_id", orgId).order("trip_id").range(lo, hi),
    ),
    allRows<{ truck_id: string; category: string; amount: number; currency: string; amount_usd: number; incurred_on: string; salary_month: string | null }>((lo, hi) =>
      admin.from("truck_costs").select("truck_id, category, amount, currency, amount_usd, incurred_on, salary_month").eq("org_id", orgId).gte("incurred_on", owningSince).order("id").range(lo, hi),
    ),
  ]);
  const error = routes.error?.message ?? trips.error ?? costs.error ?? fx.error?.message ?? fuel.error?.message ?? official.error ?? settings.error?.message ?? overrides.error?.message ?? board.error ?? truckCosts.error ?? null;

  const ratesToUsd: Record<string, number> = {};
  for (const r of fx.data ?? []) if (!(r.currency in ratesToUsd)) ratesToUsd[r.currency] = Number(r.rate_to_usd);
  const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
  // a delivered trip's days, loading to delivery
  const daysOf = new Map(board.rows.filter((b) => b.actual_delivery_at && b.days_running !== null && Number(b.days_running) >= 0).map((b) => [b.trip_id, Number(b.days_running)]));

  return {
    error,
    input: {
      today,
      routes: (routes.data ?? []).map((r) => ({ id: r.id, name: r.name, distance_km: num(r.distance_km), borders: r.borders, target_days: num(r.target_days) })),
      trips: trips.rows.map((t) => ({
        id: t.id,
        route_id: t.route_id,
        borders: t.borders,
        revenue_usd: num(t.revenue_amount),
        tonnage: num(t.tonnage),
        volume_cbm: num(t.volume_cbm),
        truck_id: t.truck_id,
        load_date: t.actual_load_date,
        days: daysOf.get(t.id) ?? null,
      })),
      costs: costs.rows.map((c) => ({
        trip_id: c.trip_id,
        category: c.category,
        amount: Number(c.amount),
        currency: c.currency,
        amount_usd: Number(c.amount_usd),
        liters: num(c.liters),
        price_per_liter: num(c.price_per_liter),
        location: c.location,
        incurred_on: c.incurred_on,
      })),
      ratesToUsd,
      fuelPrices: [
        ...((fuel.data ?? []) as FuelRow[]).map((f) => ({ ...f, price: Number(f.price), official: false })),
        ...official.rows.map((f) => ({ ...f, price: Number(f.price), official: true })),
      ],
      kmPerLitreSetting: num(settings.data?.km_per_litre),
      overrides: (overrides.data ?? []).map((o) => ({ route_id: o.route_id, category: o.category, amount: Number(o.amount), basis: o.basis })),
      owning: owningRate(truckCosts.rows, board.rows, ratesToUsd, today),
    },
  };
}

// Work out every route's estimate for the company and save it as today's.
export async function refreshEstimates(admin: SupabaseClient, orgId: string, today: string): Promise<{ estimates: SavedEstimate[]; error: string | null }> {
  const { input, error } = await loadModelInput(admin, orgId, today);
  if (error) return { estimates: [], error };
  const estimates = estimateRoutes(input);
  const computedAt = new Date().toISOString();
  if (estimates.length) {
    const { error: saveError } = await admin.from("route_estimates").upsert(
      estimates.map((e) => ({
        org_id: orgId,
        route_id: e.routeId,
        computed_on: today,
        computed_at: computedAt,
        total_usd: e.totalUsd,
        low_usd: e.lowUsd,
        high_usd: e.highUsd,
        confidence: e.confidence,
        route_trips: e.routeTrips,
        detail: { lines: e.lines, fuel: e.fuel, notes: e.notes, companyTrips: e.companyTrips, revenuePerTripUsd: e.revenuePerTripUsd, owning: e.owning ?? null },
      })),
      { onConflict: "org_id,route_id,computed_on" },
    );
    if (saveError) return { estimates: [], error: saveError.message };
  }

  // each truck's fuel use, replaced with today's figures
  const use = truckFuelUse(input);
  if (use.trucks.length) {
    const { error: useError } = await admin.from("truck_fuel_use").upsert(
      use.trucks.map((t) => ({
        org_id: orgId,
        truck_id: t.truckId,
        computed_on: today,
        trips: t.trips,
        measured_trips: t.measuredTrips,
        litres_per_100km: t.litresPer100Km,
        fleet_litres_per_100km: use.fleetLitresPer100Km,
        vs_fleet: t.vsFleet,
        last_trip_on: t.lastTripOn,
      })),
      { onConflict: "org_id,truck_id" },
    );
    if (useError) return { estimates: [], error: useError.message };
  }
  return { estimates: estimates.map((e) => ({ ...e, computedOn: today, computedAt })), error: null };
}

// A saved row back as an estimate.
export function fromRow(r: {
  route_id: string;
  computed_on: string;
  computed_at: string;
  total_usd: number | null;
  low_usd: number | null;
  high_usd: number | null;
  confidence: RouteEstimate["confidence"];
  route_trips: number;
  detail: { lines: RouteEstimate["lines"]; fuel: RouteEstimate["fuel"]; notes: string[]; companyTrips: number; revenuePerTripUsd: number | null; owning?: RouteEstimate["owning"] };
}): SavedEstimate {
  const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
  return {
    routeId: r.route_id,
    computedOn: r.computed_on,
    computedAt: r.computed_at,
    totalUsd: num(r.total_usd),
    lowUsd: num(r.low_usd),
    highUsd: num(r.high_usd),
    confidence: r.confidence,
    routeTrips: r.route_trips,
    companyTrips: r.detail.companyTrips,
    lines: r.detail.lines,
    fuel: r.detail.fuel,
    notes: r.detail.notes,
    revenuePerTripUsd: num(r.detail.revenuePerTripUsd),
    // left out (not null) on an estimate saved before the full cost existed
    ...(r.detail.owning === undefined ? {} : { owning: r.detail.owning }),
  };
}

// Owning costs as someone who can't see salaries may see them: without the
// drivers' salaries, which a truck's costs would otherwise give away.
export function withoutSalaries(e: SavedEstimate): SavedEstimate {
  if (!e.owning) return e;
  const salary = e.owning.byCategory.driver_salary ?? 0;
  const byCategory = { ...e.owning.byCategory };
  delete byCategory.driver_salary;
  const perDay = e.owning.days ? e.owning.perDayUsd - salary / e.owning.days : e.owning.perDayUsd;
  return { ...e, owning: { ...e.owning, usd: Math.round((e.owning.usd - salary) * 100) / 100, perDayUsd: Math.round(perDay * 100) / 100, byCategory, salariesHidden: true } };
}
