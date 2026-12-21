import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL } from "@/lib/auth/permissions";
import { today } from "@/lib/format";
import { fromRow, refreshEstimates, type SavedEstimate } from "@/lib/estimates/store";
import { officialStatus } from "@/lib/fuel/official";

// The Estimator's figures: each route's latest saved estimate, the one from
// about a week before (to show what changed), the fuel prices and settings
// behind them (the company's own, and the official ones with how the last
// check for a new notice went), and -- with ?route= -- that route's
// estimates over the last 90 days. If nothing has been saved for today yet (a new company, or the
// daily job hasn't run), they're worked out first.
const WEEK_DAYS = 7;
const HISTORY_DAYS = 90;

type Row = Parameters<typeof fromRow>[0];

export async function GET(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  const day = today(ctx.timeZone);
  const routeId = new URL(request.url).searchParams.get("route");
  const since = new Date(Date.parse(day + "T00:00:00Z") - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);

  const read = () => ctx.admin
    .from("route_estimates")
    .select("route_id, computed_on, computed_at, total_usd, low_usd, high_usd, confidence, route_trips, detail")
    .eq("org_id", ctx.orgId)
    .gte("computed_on", since)
    .order("computed_on", { ascending: false });
  let { data: rows, error } = await read();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (!(rows ?? []).some((r) => r.computed_on === day)) {
    const refreshed = await refreshEstimates(ctx.admin, ctx.orgId, day);
    if (refreshed.error) {
      return NextResponse.json({ error: refreshed.error }, { status: 400 });
    }
    ({ data: rows, error } = await read());
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
  }

  // latest per route, and the latest at least a week older than it
  const latest = new Map<string, SavedEstimate>();
  const weekBefore = new Map<string, { computedOn: string; totalUsd: number | null }>();
  for (const r of (rows ?? []) as Row[]) {
    const cur = latest.get(r.route_id);
    if (!cur) {
      latest.set(r.route_id, fromRow(r));
      continue;
    }
    const gap = (Date.parse(cur.computedOn) - Date.parse(r.computed_on)) / 86_400_000;
    if (gap >= WEEK_DAYS && !weekBefore.has(r.route_id)) weekBefore.set(r.route_id, { computedOn: r.computed_on, totalUsd: r.total_usd === null ? null : Number(r.total_usd) });
  }

  const [fuel, settings, official] = await Promise.all([
    ctx.admin.from("fuel_prices").select("id, org_id, country, place, price, currency, effective_on, source, note, created_at").eq("org_id", ctx.orgId).order("effective_on", { ascending: false }).limit(60),
    ctx.admin.from("estimate_settings").select("km_per_litre, updated_at").eq("org_id", ctx.orgId).maybeSingle(),
    officialStatus(ctx.admin),
  ]);

  return NextResponse.json({
    today: day,
    canEdit: CAN_EDIT_COMMERCIAL.has(ctx.role),
    estimates: [...latest.values()],
    weekBefore: Object.fromEntries(weekBefore),
    history: routeId
      ? ((rows ?? []) as Row[]).filter((r) => r.route_id === routeId).map((r) => ({ computedOn: r.computed_on, totalUsd: r.total_usd === null ? null : Number(r.total_usd) })).reverse()
      : [],
    fuelPrices: (fuel.data ?? []).map((f) => ({ ...f, price: Number(f.price), mine: true })),
    official,
    kmPerLitre: settings.data?.km_per_litre === null || settings.data?.km_per_litre === undefined ? null : Number(settings.data.km_per_litre),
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
