import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL, CAN_SEE_QUOTE_REQUESTS } from "@/lib/auth/permissions";
import { dayIn } from "@/lib/format";
import { allRows } from "@/lib/reports/rows";
import { quoteRef } from "@/lib/quotes/requests";
import { routeSlug } from "@/lib/quotes/stats";

// Safi TMS -> Quote requests (app/(app)/quotes): the company's quote page,
// the requests it brought in, newest first, and -- for those who decide
// what's on the page (CAN_EDIT_COMMERCIAL) -- every route with what it
// shows publicly and, privately, what its trips were billed over the last
// year and what a trip is estimated to cost (the Estimator's latest: trip
// costs, and with the route's share of owning costs), to help set the
// "from" price.
export async function GET() {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_SEE_QUOTE_REQUESTS.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const { data: org } = await ctx.admin.from("organizations").select("quote_slug, quote_live").eq("id", ctx.orgId).single();
  if (!org?.quote_slug) {
    return NextResponse.json({ error: "This company has no quote page yet." }, { status: 404 });
  }

  const requests = await allRows<Record<string, unknown> & { ref_no: number }>((lo, hi) =>
    ctx.admin
      .from("quote_requests")
      .select("id, ref_no, route_id, route_label, price_shown_usd, cargo, packing, weight_t, ready_on, name, company, phone, email, message, lang, source, status, status_changed_at, created_at")
      .eq("org_id", ctx.orgId)
      .order("created_at", { ascending: false })
      .order("id")
      .range(lo, hi),
  );
  if (requests.error) {
    return NextResponse.json({ error: requests.error }, { status: 400 });
  }

  // Visits to the public pages over the last 30 days (quote_page_views):
  // the company page, each route's, and all together.
  const visitsSince = dayIn(ctx.timeZone)(Date.now() - 29 * 86_400_000);
  const views = await allRows<{ route_id: string | null; views: number }>((lo, hi) =>
    ctx.admin.from("quote_page_views").select("route_id, views, route_key, day").eq("org_id", ctx.orgId).gte("day", visitsSince).order("day").order("route_key").range(lo, hi),
  );
  const byRoute: Record<string, number> = {};
  let companyVisits = 0;
  for (const v of views.rows) {
    if (v.route_id) byRoute[v.route_id] = (byRoute[v.route_id] ?? 0) + v.views;
    else companyVisits += v.views;
  }
  const visits = { days: 30, total: views.rows.reduce((n, v) => n + v.views, 0), company: companyVisits, byRoute };

  const canPublish = CAN_EDIT_COMMERCIAL.has(ctx.role);
  let routes: unknown[] | null = null;
  if (canPublish) {
    const since = dayIn(ctx.timeZone)(Date.now() - 365 * 86_400_000);
    const estSince = dayIn(ctx.timeZone)(Date.now() - 14 * 86_400_000);
    const [allRoutes, pubs, billed, estimates] = await Promise.all([
      allRows<{ id: string; name: string; origin: string; destination: string; borders: string[] | null }>((lo, hi) =>
        ctx.admin.from("routes").select("id, name, origin, destination, borders").eq("org_id", ctx.orgId).order("name").order("id").range(lo, hi),
      ),
      allRows<{ route_id: string; slug: string; shown: boolean; price_from_usd: number | null; valid_until: string | null }>((lo, hi) =>
        ctx.admin.from("published_routes").select("route_id, slug, shown, price_from_usd, valid_until").eq("org_id", ctx.orgId).order("route_id").range(lo, hi),
      ),
      allRows<{ route_id: string; revenue_usd: number | null; actual_delivery_at: string | null }>((lo, hi) =>
        ctx.admin
          .from("trip_board")
          .select("trip_id, route_id, revenue_usd, actual_delivery_at")
          .eq("org_id", ctx.orgId)
          .gte("actual_load_date", since)
          .order("trip_id")
          .range(lo, hi),
      ),
      allRows<{ route_id: string; computed_on: string; total_usd: number | null; confidence: string; owning: unknown }>((lo, hi) =>
        ctx.admin
          .from("route_estimates")
          .select("route_id, computed_on, total_usd, confidence, owning:detail->owning")
          .eq("org_id", ctx.orgId)
          .gte("computed_on", estSince)
          .order("computed_on", { ascending: false })
          .order("route_id")
          .range(lo, hi),
      ),
    ]);
    const readError = allRoutes.error ?? pubs.error ?? billed.error ?? estimates.error;
    if (readError) {
      return NextResponse.json({ error: readError }, { status: 400 });
    }
    const pubBy = new Map(pubs.rows.map((p) => [p.route_id, p]));
    const estBy = new Map<string, (typeof estimates.rows)[number]>();
    for (const e of estimates.rows) if (!estBy.has(e.route_id)) estBy.set(e.route_id, e);
    routes = allRoutes.rows.map((r) => {
      const trips = billed.rows.filter((t) => t.route_id === r.id);
      const revenues = trips.map((t) => Number(t.revenue_usd || 0)).filter((n) => n > 0).sort((a, b) => a - b);
      const p = pubBy.get(r.id);
      return {
        routeId: r.id,
        name: r.name,
        label: `${r.origin.split(",")[0].trim()} → ${r.destination.split(",")[0].trim()}`,
        borders: (r.borders ?? []).filter(Boolean),
        slug: p?.slug ?? routeSlug(r.origin, r.destination),
        shown: p?.shown ?? false,
        priceFromUsd: p?.price_from_usd !== null && p?.price_from_usd !== undefined ? Number(p.price_from_usd) : null,
        validUntil: p?.valid_until ?? null,
        billed: { trips: trips.length, delivered: trips.filter((t) => t.actual_delivery_at).length, low: revenues[0] ?? null, high: revenues[revenues.length - 1] ?? null },
        estimate: (() => {
          const e = estBy.get(r.id);
          if (!e || e.total_usd === null) return null;
          const trip = Number(e.total_usd);
          const owningUsd = e.owning && typeof e.owning === "object" && "usd" in e.owning ? Number((e.owning as { usd: unknown }).usd) : 0;
          return { computedOn: e.computed_on, confidence: e.confidence, tripUsd: trip, fullUsd: owningUsd > 0 ? Math.round((trip + owningUsd) * 100) / 100 : null };
        })(),
      };
    });
  }

  return NextResponse.json({
    page: { slug: org.quote_slug, live: org.quote_live },
    canPublish,
    requests: requests.rows.map((r) => ({ ...r, ref: quoteRef(r.ref_no) })),
    routes,
    visits,
  });
}
