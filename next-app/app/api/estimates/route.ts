import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL, CAN_SEE_SALARIES } from "@/lib/auth/permissions";
import { today } from "@/lib/format";
import { allRows } from "@/lib/reports/rows";
import { fromRow, refreshEstimates, withoutSalaries, type SavedEstimate } from "@/lib/estimates/store";
import { officialStatus } from "@/lib/fuel/official";

// The Estimator's figures: each route's latest saved estimate, the one from
// about a week before (to show what changed), the fuel prices and settings
// behind them (the company's own, and the official ones with how the last
// check for a new notice went), each truck's fuel use, and -- with ?route=
// -- that route's estimates over the last 90 days and its full estimates
// from a day, a week and a month before, to explain what changed. If
// nothing has been saved for today yet (a new company, or the daily job
// hasn't run), they're worked out first. Driver salaries are taken out of
// the owning costs for anyone who can't see salaries.
const WEEK_DAYS = 7;
const HISTORY_DAYS = 90;
const COMPARE: Record<string, number> = { day: 1, week: 7, month: 30 };

type Row = Parameters<typeof fromRow>[0];
type Light = { route_id: string; computed_on: string; total_usd: number | null };
const FULL = "route_id, computed_on, computed_at, total_usd, low_usd, high_usd, confidence, route_trips, detail";
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);

export async function GET(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  const day = today(ctx.timeZone);
  const routeId = new URL(request.url).searchParams.get("route");
  const since = new Date(Date.parse(day + "T00:00:00Z") - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const salaries = CAN_SEE_SALARIES.has(ctx.role);
  const shown = (e: SavedEstimate) => (salaries ? e : withoutSalaries(e));

  // every route's totals over the last 90 days, newest first
  const read = () => allRows<Light>((lo, hi) =>
    ctx.admin.from("route_estimates").select("route_id, computed_on, total_usd").eq("org_id", ctx.orgId).gte("computed_on", since).order("computed_on", { ascending: false }).order("route_id").range(lo, hi),
  );
  let light = await read();
  if (light.error) {
    return NextResponse.json({ error: light.error }, { status: 400 });
  }
  if (!light.rows.some((r) => r.computed_on === day)) {
    const refreshed = await refreshEstimates(ctx.admin, ctx.orgId, day);
    if (refreshed.error) {
      return NextResponse.json({ error: refreshed.error }, { status: 400 });
    }
    light = await read();
    if (light.error) {
      return NextResponse.json({ error: light.error }, { status: 400 });
    }
  }

  // the latest per route, and the latest at least a week older than it
  const latestDay = new Map<string, string>();
  const weekBefore = new Map<string, { computedOn: string; totalUsd: number | null }>();
  for (const r of light.rows) {
    const cur = latestDay.get(r.route_id);
    if (!cur) {
      latestDay.set(r.route_id, r.computed_on);
      continue;
    }
    if (daysBetween(r.computed_on, cur) >= WEEK_DAYS && !weekBefore.has(r.route_id)) weekBefore.set(r.route_id, { computedOn: r.computed_on, totalUsd: r.total_usd === null ? null : Number(r.total_usd) });
  }

  // for the route asked about: the latest estimate a day, a week and a
  // month before its latest
  const compareDays: Record<string, string> = {};
  if (routeId && latestDay.has(routeId)) {
    const cur = latestDay.get(routeId)!;
    const own = light.rows.filter((r) => r.route_id === routeId);
    for (const [k, n] of Object.entries(COMPARE)) {
      const hit = own.find((r) => daysBetween(r.computed_on, cur) >= n);
      if (hit) compareDays[k] = hit.computed_on;
    }
  }

  const latestDays = [...new Set(latestDay.values())];
  const [full, compareRows, fuel, settings, official, trucks] = await Promise.all([
    allRows<Row>((lo, hi) => ctx.admin.from("route_estimates").select(FULL).eq("org_id", ctx.orgId).in("computed_on", latestDays).order("route_id").order("computed_on").range(lo, hi)),
    routeId && Object.keys(compareDays).length
      ? ctx.admin.from("route_estimates").select(FULL).eq("org_id", ctx.orgId).eq("route_id", routeId).in("computed_on", [...new Set(Object.values(compareDays))])
      : Promise.resolve({ data: [] as Row[], error: null }),
    ctx.admin.from("fuel_prices").select("id, org_id, country, place, price, currency, effective_on, source, note, created_at").eq("org_id", ctx.orgId).order("effective_on", { ascending: false }).limit(60),
    ctx.admin.from("estimate_settings").select("km_per_litre, updated_at").eq("org_id", ctx.orgId).maybeSingle(),
    officialStatus(ctx.admin),
    ctx.admin.from("truck_fuel_use").select("truck_id, computed_on, trips, measured_trips, litres_per_100km, fleet_litres_per_100km, vs_fleet, last_trip_on").eq("org_id", ctx.orgId),
  ]);
  if (full.error || compareRows.error) {
    return NextResponse.json({ error: full.error ?? compareRows.error?.message }, { status: 400 });
  }

  const estimates = full.rows.filter((r) => latestDay.get(r.route_id) === r.computed_on).map((r) => shown(fromRow(r)));
  const compare: Record<string, SavedEstimate> = {};
  for (const [k, d] of Object.entries(compareDays)) {
    const r = ((compareRows.data ?? []) as Row[]).find((x) => x.computed_on === d);
    if (r) compare[k] = shown(fromRow(r));
  }
  const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));

  return NextResponse.json({
    today: day,
    canEdit: CAN_EDIT_COMMERCIAL.has(ctx.role),
    salariesHidden: !salaries,
    estimates,
    weekBefore: Object.fromEntries(weekBefore),
    history: routeId
      ? light.rows.filter((r) => r.route_id === routeId).map((r) => ({ computedOn: r.computed_on, totalUsd: num(r.total_usd) })).reverse()
      : [],
    compare,
    fuelPrices: (fuel.data ?? []).map((f) => ({ ...f, price: Number(f.price), mine: true })),
    official,
    kmPerLitre: num(settings.data?.km_per_litre),
    truckFuel: (trucks.data ?? []).map((t) => ({
      truckId: t.truck_id,
      computedOn: t.computed_on,
      trips: t.trips,
      measuredTrips: t.measured_trips,
      litresPer100Km: num(t.litres_per_100km),
      fleetLitresPer100Km: num(t.fleet_litres_per_100km),
      vsFleet: num(t.vs_fleet),
      lastTripOn: t.last_trip_on,
    })),
  });
}

// Work everything out again now.
export async function POST() {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  const { estimates, error } = await refreshEstimates(ctx.admin, ctx.orgId, today(ctx.timeZone));
  if (error) {
    return NextResponse.json({ error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, routes: estimates.length });
}
