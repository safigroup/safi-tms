import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { allRows, chunks } from "@/lib/reports/rows";
import { sameCrossing, usualCosts } from "@/lib/trips/recall";
import type { BoardTrip, TripCost } from "@/lib/types";

// Earlier trips on the same road as this one -- the same route through the
// same border crossing -- for the Cost docket's "From past trips": the most
// recent with costs, one of them in full (its costs and its border times,
// to group them by stretch of road), and what each cost usually comes to
// on this road. ?source= picks which earlier trip; the newest by default.
// Read-only, for every role, like the costs themselves.
const KEEP = 6;
const LOOK = 40;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  const { id } = await params;
  const { data: trip } = await ctx.admin
    .from("trip_board")
    .select("trip_id, route_id, borders")
    .eq("org_id", ctx.orgId)
    .eq("trip_id", id)
    .maybeSingle();
  if (!trip) {
    return NextResponse.json({ error: "trip not found" }, { status: 404 });
  }

  // The newest trips on the route that have loaded, then those through the
  // same crossing, then those with any costs.
  const { data: onRoute, error } = await ctx.admin
    .from("trip_board")
    .select("*")
    .eq("org_id", ctx.orgId)
    .eq("route_id", trip.route_id)
    .neq("trip_id", id)
    .not("actual_load_date", "is", null)
    .order("actual_load_date", { ascending: false })
    .order("trip_id")
    .limit(LOOK);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const sameRoad = ((onRoute ?? []) as BoardTrip[]).filter((t) => sameCrossing(t.borders, trip.borders));
  const withCosts = sameRoad.filter((t) => Number(t.cost_entries || 0) > 0).slice(0, KEEP);
  if (!withCosts.length) {
    return NextResponse.json({ sources: [], source: null, usual: {} });
  }

  const ids = withCosts.map((t) => t.trip_id);
  const costs = await Promise.all(chunks(ids).map((batch) =>
    allRows<TripCost>((lo, hi) => ctx.admin.from("trip_costs").select("*").eq("org_id", ctx.orgId).in("trip_id", batch).order("incurred_on").order("id").range(lo, hi)),
  ));
  const failed = costs.find((c) => c.error)?.error;
  if (failed) {
    return NextResponse.json({ error: failed }, { status: 400 });
  }
  const allCosts = costs.flatMap((c) => c.rows);

  const wanted = new URL(request.url).searchParams.get("source");
  const source = withCosts.find((t) => t.trip_id === wanted) ?? withCosts[0];
  const { data: events, error: eventsError } = await ctx.admin
    .from("trip_events")
    .select("event_type, location, occurred_at, from_status, to_status")
    .eq("org_id", ctx.orgId)
    .eq("trip_id", source.trip_id)
    .order("occurred_at");
  if (eventsError) {
    return NextResponse.json({ error: eventsError.message }, { status: 400 });
  }

  return NextResponse.json({
    sources: withCosts.map((t) => ({
      trip_id: t.trip_id,
      trip_no: t.trip_no,
      actual_load_date: t.actual_load_date,
      status: t.status,
      fleet_no: t.fleet_no,
      costs: Number(t.cost_entries || 0),
      cost_usd: Number(t.cost_usd || 0),
    })),
    source: { trip: source, costs: allCosts.filter((c) => c.trip_id === source.trip_id), events: events ?? [] },
    usual: usualCosts(allCosts),
  });
}
