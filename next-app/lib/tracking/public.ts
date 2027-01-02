import "server-only";
import { unstable_cache } from "next/cache";
import { dayIn } from "@/lib/format";
import { allRows, chunks } from "@/lib/reports/rows";
import { createAdminClientInternal } from "@/lib/supabase/admin";
import { routeStats, type StatEvent, type StatTrip } from "@/lib/quotes/stats";
import { borderCrossings, placeName, samePlace } from "@/lib/trips/timeline";

// A customer's tracking page (app/t/<token>), read with the service role
// because nobody signs in to see it. Like the public quote pages, the
// client never leaves this file, and what comes out is only what the page
// shows: the company's name, logo and contact details; the trip's route,
// steps and expected date; its cargo papers, plates and driver when the
// link shows them; the notes the company chose to share; whether the signed
// POD can be viewed. Never a price, a cost, an invoice or another trip.
//
// Read fresh on every visit (a step logged on the Board shows at once);
// only the route's usual border times are cached, for an hour.

export const LINK_DAYS_AFTER_DELIVERY = 30;
export const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

export type TrackingCompany = {
  name: string;
  logo: string | null;
  color: string | null;
  phone: string | null;
  email: string | null;
  timeZone: string;
};

export type TrackingStage = "booked" | "loading" | "road" | "border" | "delivered";

export type TrackingCrossing = {
  name: string;
  arrivedAt: string | null;
  clearedAt: string | null;
  // The route's usual time here, from the company's trips (null without
  // enough of them).
  usualHours: number | null;
};

export type TrackingPage = {
  ended: false;
  token: string;
  // The language it was shared in (null: not chosen).
  lang: "en" | "fr" | null;
  company: TrackingCompany;
  stage: TrackingStage;
  tripNo: string;
  customer: string;
  ref: string | null;
  cargo: string | null;
  container: string | null;
  seal: string | null;
  truck: string | null;
  trailer: string | null;
  driver: string | null;
  // Town names: "Dar es Salaam", from "Dar es Salaam, TZ".
  origin: string;
  destination: string;
  crossings: TrackingCrossing[];
  plannedLoad: string | null;
  plannedEta: string | null;
  loadingAt: string | null;
  departedAt: string | null;
  deliveredAt: string | null;
  podAt: string | null;
  // Running past its planned delivery date.
  late: boolean;
  notes: { at: string; body: string }[];
  lastUpdate: string | null;
  pod: boolean;
  // The day the link stops working, once delivered (company's calendar).
  worksUntil: string | null;
};

export type TrackingEnded = { ended: true; company: TrackingCompany | null; lang: "en" | "fr" | null };

const town = (s: string | null) => (s ?? "").split(",")[0].trim();
const DAY_MS = 86_400_000;

type Link = { id: string; org_id: string; trip_id: string; show_driver: boolean; show_plates: boolean; show_pod: boolean; lang: "en" | "fr" | null; stopped_at: string | null };

export async function findLink(token: string): Promise<Link | null> {
  if (!TOKEN.test(token)) return null;
  const admin = createAdminClientInternal();
  const { data } = await admin
    .from("trip_links")
    .select("id, org_id, trip_id, show_driver, show_plates, show_pod, lang, stopped_at")
    .eq("token", token)
    .maybeSingle();
  return (data as Link | null) ?? null;
}

// Whether a trip delivered at `deliveredAt` can still be tracked now.
export function stillOpen(deliveredAt: string | null, now = Date.now()) {
  return !deliveredAt || Date.parse(deliveredAt) + LINK_DAYS_AFTER_DELIVERY * DAY_MS > now;
}

async function company(orgId: string): Promise<TrackingCompany | null> {
  const admin = createAdminClientInternal();
  const { data: org } = await admin
    .from("organizations")
    .select("name, legal_name, logo, brand_color, contact_phone, contact_email, time_zone")
    .eq("id", orgId)
    .maybeSingle();
  if (!org) return null;
  return {
    name: org.legal_name || org.name,
    logo: org.logo || null,
    color: /^#[0-9a-f]{6}$/i.test(org.brand_color ?? "") ? org.brand_color : null,
    phone: org.contact_phone || null,
    email: org.contact_email || null,
    timeZone: org.time_zone || "UTC",
  };
}

// The route's usual time at each border, from the company's delivered trips
// over the last year (the quote pages' rule: 5 crossings or more).
const usualBorderHours = (orgId: string, routeId: string, borders: string[], timeZone: string) =>
  unstable_cache(
    async () => {
      const admin = createAdminClientInternal();
      const day = dayIn(timeZone);
      const since = day(Date.now() - 365 * DAY_MS);
      const trips = await allRows<{ trip_id: string; route_id: string; actual_load_date: string | null; actual_delivery_at: string | null }>((lo, hi) =>
        admin
          .from("trip_board")
          .select("trip_id, route_id, actual_load_date, actual_delivery_at")
          .eq("org_id", orgId)
          .eq("route_id", routeId)
          .gte("actual_load_date", since)
          .not("actual_delivery_at", "is", null)
          .order("trip_id")
          .range(lo, hi),
      );
      const batches = await Promise.all(chunks(trips.rows.map((t) => t.trip_id)).map((ids) =>
        allRows<StatEvent>((lo, hi) =>
          admin
            .from("trip_events")
            .select("trip_id, event_type, location, occurred_at")
            .eq("org_id", orgId)
            .in("trip_id", ids)
            .in("event_type", ["border_arrival", "border_cleared"])
            .order("occurred_at")
            .order("id")
            .range(lo, hi),
        ),
      ));
      const statTrips: StatTrip[] = trips.rows.map((t) => ({
        trip_id: t.trip_id,
        route_id: t.route_id,
        actual_load_date: t.actual_load_date,
        delivered_on: t.actual_delivery_at ? day(t.actual_delivery_at) : null,
      }));
      const stats = routeStats(borders, statTrips, batches.flatMap((b) => b.rows));
      return Object.fromEntries((stats?.borders ?? []).map((b) => [b.name, b.hours]));
    },
    ["tracking-border-hours", orgId, routeId, borders.join("|")],
    { revalidate: 3600 },
  )();

export async function loadTracking(token: string): Promise<TrackingPage | TrackingEnded | null> {
  const link = await findLink(token);
  if (!link) return null;
  const owner = await company(link.org_id);
  if (link.stopped_at || !owner) return { ended: true, company: owner, lang: link.lang };

  const admin = createAdminClientInternal();
  const [{ data: trip }, { data: events }, { data: notes }, { data: pod }] = await Promise.all([
    admin
      .from("trip_board")
      .select("trip_no, status, customer, route_id, borders, origin, destination, planned_load_date, planned_eta, actual_load_date, actual_delivery_at, pod_received_at, commodity, tonnage, container_no, seal_no, horse_reg, trailer_reg, driver, customer_ref")
      .eq("trip_id", link.trip_id)
      .eq("org_id", link.org_id)
      .maybeSingle(),
    admin
      .from("trip_events")
      .select("event_type, location, occurred_at, from_status, to_status")
      .eq("trip_id", link.trip_id)
      .eq("org_id", link.org_id)
      .order("occurred_at"),
    admin
      .from("trip_notes")
      .select("body, created_at")
      .eq("trip_id", link.trip_id)
      .eq("org_id", link.org_id)
      .eq("shared", true)
      .order("created_at", { ascending: false })
      .limit(50),
    admin
      .from("trip_documents")
      .select("status, storage_path")
      .eq("trip_id", link.trip_id)
      .eq("org_id", link.org_id)
      .eq("doc_type", "pod")
      .maybeSingle(),
  ]);
  if (!trip || !stillOpen(trip.actual_delivery_at)) return { ended: true, company: owner, lang: link.lang };

  const borders: string[] = (trip.borders ?? []).filter(Boolean);
  const all = events ?? [];
  const usual = borders.length ? await usualBorderHours(link.org_id, trip.route_id, borders, owner.timeZone) : {};
  // Each border on the route, matched to its crossing in order.
  const found = borderCrossings(all);
  const used = new Set<(typeof found)[number]>();
  const crossings: TrackingCrossing[] = borders.map((b) => {
    const c = found.find((x) => !used.has(x) && samePlace(x.location, b)) ?? null;
    if (c) used.add(c);
    return { name: placeName(b), arrivedAt: c?.arrivedAt ?? null, clearedAt: c?.clearedAt ?? null, usualHours: usual[b] ?? null };
  });
  const statusAt = (match: (e: (typeof all)[number]) => boolean) => all.find((e) => e.event_type === "status_change" && match(e))?.occurred_at ?? null;

  const s = trip.status as string;
  const stage: TrackingStage =
    s === "draft" || s === "allocated" ? "booked"
    : s === "loading" ? "loading"
    : s === "in_transit" ? "road"
    : s === "at_border" ? "border"
    : "delivered";
  const day = dayIn(owner.timeZone);
  const today = day(Date.now());
  const running = stage === "loading" || stage === "road" || stage === "border";
  const shared = (notes ?? []).map((n) => ({ at: n.created_at as string, body: n.body as string }));
  const times = [...all.map((e) => e.occurred_at as string), ...shared.map((n) => n.at), trip.actual_delivery_at, trip.pod_received_at].filter((x): x is string => !!x);
  const podReady = link.show_pod && !!trip.pod_received_at && pod?.status === "received" && !!pod.storage_path;

  return {
    ended: false,
    token,
    lang: link.lang,
    company: owner,
    stage,
    tripNo: trip.trip_no,
    customer: trip.customer,
    ref: trip.customer_ref || null,
    cargo: [trip.commodity, trip.tonnage ? `${Number(trip.tonnage)} t` : null].filter(Boolean).join(", ") || null,
    container: link.show_plates ? trip.container_no || null : null,
    seal: link.show_plates ? trip.seal_no || null : null,
    truck: link.show_plates ? trip.horse_reg || null : null,
    trailer: link.show_plates ? trip.trailer_reg || null : null,
    driver: link.show_driver ? trip.driver || null : null,
    origin: town(trip.origin),
    destination: town(trip.destination),
    crossings,
    plannedLoad: trip.planned_load_date,
    plannedEta: trip.planned_eta,
    loadingAt: statusAt((e) => e.to_status === "loading"),
    departedAt: statusAt((e) => e.from_status === "loading" && e.to_status === "in_transit"),
    deliveredAt: trip.actual_delivery_at,
    podAt: trip.pod_received_at,
    late: running && !!trip.planned_eta && trip.planned_eta < today,
    notes: shared,
    lastUpdate: times.sort().at(-1) ?? null,
    pod: podReady,
    worksUntil: trip.actual_delivery_at ? day(Date.parse(trip.actual_delivery_at) + LINK_DAYS_AFTER_DELIVERY * DAY_MS) : null,
  };
}

// The signed POD's file, for app/t/<token>/pod: a link valid for a minute,
// or null when this link doesn't show it.
export async function podFileUrl(token: string): Promise<string | null> {
  const link = await findLink(token);
  if (!link || link.stopped_at || !link.show_pod) return null;
  const admin = createAdminClientInternal();
  const [{ data: trip }, { data: pod }] = await Promise.all([
    admin.from("trip_board").select("actual_delivery_at, pod_received_at").eq("trip_id", link.trip_id).eq("org_id", link.org_id).maybeSingle(),
    admin.from("trip_documents").select("status, storage_path").eq("trip_id", link.trip_id).eq("org_id", link.org_id).eq("doc_type", "pod").maybeSingle(),
  ]);
  if (!trip?.pod_received_at || !stillOpen(trip.actual_delivery_at) || pod?.status !== "received" || !pod.storage_path) return null;
  const { data } = await admin.storage.from("trip-docs").createSignedUrl(pod.storage_path, 60);
  return data?.signedUrl ?? null;
}

// One visit from outside the company (POST /api/track-views).
export async function countTrackingView(token: string): Promise<void> {
  const link = await findLink(token);
  if (!link || link.stopped_at) return;
  const admin = createAdminClientInternal();
  const { error } = await admin.rpc("count_trip_link_view", { p_link: link.id });
  if (error) console.error("[countTrackingView]", error.message);
}
