import "server-only";
import { unstable_cache } from "next/cache";
import { dayIn } from "@/lib/format";
import { allRows, chunks } from "@/lib/reports/rows";
import { createAdminClientInternal } from "@/lib/supabase/admin";
import { routeStats, type RouteStats, type StatEvent, type StatTrip } from "./stats";

// A company's public quote page (app/q), read with the service role
// because nobody signs in to see it. Like createDemoRequest, the client
// never leaves this file, and what comes out is only what the page shows:
// the company's name and printed contact details, the routes it chose to
// publish with their "from" price and date, and the time figures worked
// out from its trips (lib/quotes/stats.ts). Never a rate card, a cost, a
// customer, a driver or a single trip.
//
// Cached per page for 15 minutes; saving the page's settings refreshes it
// at once (revalidateTag(quotePageTag(slug))).

export type PublicRoute = {
  slug: string;
  routeId: string;
  // Town names: "Dar es Salaam", from "Dar es Salaam, TZ".
  from: string;
  to: string;
  borders: string[];
  distanceKm: number | null;
  // Null: "on request" (none set, or past its date).
  priceFromUsd: number | null;
  validUntil: string | null;
  stats: RouteStats;
};

export type PublicQuotePage = {
  slug: string;
  company: { name: string; phone: string | null; email: string | null; address: string | null };
  routes: PublicRoute[];
};

export const quotePageTag = (slug: string) => `quote-page:${slug}`;

const town = (s: string | null) => (s ?? "").split(",")[0].trim();
// How far back trips count toward the time figures.
const WINDOW_DAYS = 365;

async function load(slug: string): Promise<PublicQuotePage | null> {
  const admin = createAdminClientInternal();
  const { data: org } = await admin
    .from("organizations")
    .select("id, name, legal_name, contact_phone, contact_email, address, time_zone, quote_live")
    .eq("quote_slug", slug)
    .maybeSingle();
  if (!org || !org.quote_live) return null;
  const day = dayIn(org.time_zone || "UTC");
  const today = day(Date.now());

  const { data: pubs } = await admin
    .from("published_routes")
    .select("route_id, slug, price_from_usd, valid_until")
    .eq("org_id", org.id)
    .eq("shown", true);
  const ids = (pubs ?? []).map((p) => p.route_id);
  const { data: routes } = ids.length
    ? await admin.from("routes").select("id, origin, destination, distance_km, borders").eq("org_id", org.id).in("id", ids)
    : { data: [] as { id: string; origin: string; destination: string; distance_km: number | null; borders: string[] | null }[] };

  const since = day(Date.now() - WINDOW_DAYS * 86_400_000);
  const trips = ids.length
    ? await allRows<{ trip_id: string; route_id: string; actual_load_date: string | null; actual_delivery_at: string | null }>((lo, hi) =>
        admin
          .from("trip_board")
          .select("trip_id, route_id, actual_load_date, actual_delivery_at")
          .eq("org_id", org.id)
          .in("route_id", ids)
          .gte("actual_load_date", since)
          .not("actual_delivery_at", "is", null)
          .order("trip_id")
          .range(lo, hi),
      )
    : { rows: [], error: null };
  const eventBatches = await Promise.all(chunks(trips.rows.map((t) => t.trip_id)).map((chunk) =>
    allRows<StatEvent>((lo, hi) =>
      admin
        .from("trip_events")
        .select("trip_id, event_type, location, occurred_at")
        .eq("org_id", org.id)
        .in("trip_id", chunk)
        .in("event_type", ["border_arrival", "border_cleared"])
        .order("occurred_at")
        .order("id")
        .range(lo, hi),
    ),
  ));
  const events = eventBatches.flatMap((b) => b.rows);
  const statTrips: StatTrip[] = trips.rows.map((t) => ({
    trip_id: t.trip_id,
    route_id: t.route_id,
    actual_load_date: t.actual_load_date,
    delivered_on: t.actual_delivery_at ? day(t.actual_delivery_at) : null,
  }));

  const byId = new Map((routes ?? []).map((r) => [r.id, r]));
  const published: PublicRoute[] = [];
  for (const p of pubs ?? []) {
    const r = byId.get(p.route_id);
    if (!r) continue;
    const borders = (r.borders ?? []).filter(Boolean);
    const current = p.valid_until === null || p.valid_until >= today;
    published.push({
      slug: p.slug,
      routeId: r.id,
      from: town(r.origin),
      to: town(r.destination),
      borders,
      distanceKm: r.distance_km ? Number(r.distance_km) : null,
      priceFromUsd: p.price_from_usd !== null && current ? Number(p.price_from_usd) : null,
      validUntil: p.price_from_usd !== null && current ? p.valid_until : null,
      stats: routeStats(borders, statTrips.filter((t) => t.route_id === r.id), events),
    });
  }
  // Most-travelled first, then by name.
  published.sort((a, b) => (b.stats?.trips ?? 0) - (a.stats?.trips ?? 0) || `${a.from} ${a.to}`.localeCompare(`${b.from} ${b.to}`));

  return {
    slug,
    company: { name: org.legal_name || org.name, phone: org.contact_phone, email: org.contact_email, address: org.address },
    routes: published,
  };
}

export function loadQuotePage(slug: string): Promise<PublicQuotePage | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return Promise.resolve(null);
  return unstable_cache(() => load(slug), ["quote-page", slug], { tags: [quotePageTag(slug)], revalidate: 900 })();
}

// Every live quote page and its routes, for the sitemap.
export async function liveQuotePages(): Promise<{ slug: string; routes: string[] }[]> {
  const admin = createAdminClientInternal();
  const { data: orgs } = await admin.from("organizations").select("id, quote_slug").eq("quote_live", true).not("quote_slug", "is", null);
  if (!orgs?.length) return [];
  const { data: pubs } = await admin.from("published_routes").select("org_id, slug").eq("shown", true).in("org_id", orgs.map((o) => o.id));
  return orgs.map((o) => ({ slug: o.quote_slug as string, routes: (pubs ?? []).filter((p) => p.org_id === o.id).map((p) => p.slug) }));
}
