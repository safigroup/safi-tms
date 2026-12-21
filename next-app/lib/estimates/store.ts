import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "@/lib/reports/rows";
import { estimateRoutes, type ModelInput, type RouteEstimate, type SavedEstimate } from "@/lib/estimates/model";

// Gathers one company's data for the route-estimate model
// (lib/estimates/model.ts), runs it, and saves the day's estimate for every
// route in route_estimates -- once a day from /api/cron/route-estimates,
// and whenever someone asks for it again (a fuel price entered, "work it
// out again"). Saving again on the same day replaces that day's row.

// Trips whose costs are all in: delivered or later.
const DONE = ["delivered", "pod_received", "invoiced", "closed"];

export type { SavedEstimate };

export async function loadModelInput(admin: SupabaseClient, orgId: string, today: string): Promise<{ input: ModelInput; error: string | null }> {
  const [routes, trips, costs, fx, fuel, settings, overrides] = await Promise.all([
    admin.from("routes").select("id, name, distance_km, borders").eq("org_id", orgId),
    allRows<{ id: string; route_id: string; borders: string[] | null; revenue_amount: number | null; tonnage: number | null; volume_cbm: number | null }>((lo, hi) =>
      admin.from("trips").select("id, route_id, borders, revenue_amount, tonnage, volume_cbm").eq("org_id", orgId).in("status", DONE).order("id").range(lo, hi),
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
    // the company's own prices, and official ones shared by all
    admin.from("fuel_prices").select("country, place, price, currency, effective_on, source, org_id").or(`org_id.eq.${orgId},org_id.is.null`),
    admin.from("estimate_settings").select("km_per_litre").eq("org_id", orgId).maybeSingle(),
    admin.from("route_cost_templates").select("route_id, category, amount, basis").eq("org_id", orgId),
  ]);
  const error = routes.error?.message ?? trips.error ?? costs.error ?? fx.error?.message ?? fuel.error?.message ?? settings.error?.message ?? overrides.error?.message ?? null;

  const ratesToUsd: Record<string, number> = {};
  for (const r of fx.data ?? []) if (!(r.currency in ratesToUsd)) ratesToUsd[r.currency] = Number(r.rate_to_usd);
  const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));

  return {
    error,
    input: {
      today,
      routes: (routes.data ?? []).map((r) => ({ id: r.id, name: r.name, distance_km: num(r.distance_km), borders: r.borders })),
      trips: trips.rows.map((t) => ({ id: t.id, route_id: t.route_id, borders: t.borders, revenue_usd: num(t.revenue_amount), tonnage: num(t.tonnage), volume_cbm: num(t.volume_cbm) })),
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
      // a company's own price for a country comes before an official one
      // of the same date
      fuelPrices: (fuel.data ?? [])
        .sort((a, b) => (a.org_id ? 0 : 1) - (b.org_id ? 0 : 1))
        .map((f) => ({ country: f.country, place: f.place, price: Number(f.price), currency: f.currency, effective_on: f.effective_on, source: f.source })),
      kmPerLitreSetting: num(settings.data?.km_per_litre),
      overrides: (overrides.data ?? []).map((o) => ({ route_id: o.route_id, category: o.category, amount: Number(o.amount), basis: o.basis })),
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
        detail: { lines: e.lines, fuel: e.fuel, notes: e.notes, companyTrips: e.companyTrips, revenuePerTripUsd: e.revenuePerTripUsd },
      })),
      { onConflict: "org_id,route_id,computed_on" },
    );
    if (saveError) return { estimates: [], error: saveError.message };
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
  detail: { lines: RouteEstimate["lines"]; fuel: RouteEstimate["fuel"]; notes: string[]; companyTrips: number; revenuePerTripUsd: number | null };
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
  };
}
