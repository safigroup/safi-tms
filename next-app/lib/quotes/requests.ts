import "server-only";
import { createHash } from "crypto";
import { dayIn } from "@/lib/format";
import { createAdminClientInternal } from "@/lib/supabase/admin";

// A quote request from a public route page (POST /api/quote-requests). Like
// createDemoRequest, the service-role client stays in this file and does
// one thing: check the route is on a live quote page, then record the
// request, at most 5 an hour from one address (stored only as a hash).

export type QuoteRequestInput = {
  page: string;
  route: string;
  cargo: string;
  packing: "container_40" | "container_20" | "loose";
  weightT: number | null;
  readyOn: string | null;
  name: string;
  company: string | null;
  phone: string;
  email: string | null;
  message: string | null;
  lang: "en" | "fr";
  source: string | null;
};

export type QuoteRequestSaved = {
  orgId: string;
  companyName: string;
  ref: string;
  routeLabel: string;
  priceShownUsd: number | null;
};

const MAX_PER_IP_PER_HOUR = 5;

export const quoteRef = (n: number) => `QR-${String(n).padStart(4, "0")}`;

export async function createQuoteRequest(
  input: QuoteRequestInput,
  ip: string,
): Promise<{ ok: true; saved: QuoteRequestSaved } | { ok: false; reason: "not_found" | "rate_limited" | "failed" }> {
  const admin = createAdminClientInternal();
  const { data: org } = await admin
    .from("organizations")
    .select("id, name, legal_name, time_zone, quote_live")
    .eq("quote_slug", input.page)
    .maybeSingle();
  if (!org?.quote_live) return { ok: false, reason: "not_found" };
  const { data: pub } = await admin
    .from("published_routes")
    .select("route_id, price_from_usd, valid_until, shown")
    .eq("org_id", org.id)
    .eq("slug", input.route)
    .maybeSingle();
  if (!pub?.shown) return { ok: false, reason: "not_found" };
  const { data: route } = await admin.from("routes").select("origin, destination").eq("id", pub.route_id).eq("org_id", org.id).maybeSingle();
  if (!route) return { ok: false, reason: "not_found" };

  const ipHash = createHash("sha256").update(ip).digest("hex");
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count, error: countError } = await admin
    .from("quote_requests")
    .select("id", { count: "exact", head: true })
    .eq("ip_hash", ipHash)
    .gte("created_at", since);
  if (countError) {
    console.error("[createQuoteRequest] rate-limit lookup failed:", countError.message);
    return { ok: false, reason: "failed" };
  }
  if ((count ?? 0) >= MAX_PER_IP_PER_HOUR) return { ok: false, reason: "rate_limited" };

  const today = dayIn(org.time_zone || "UTC")(Date.now());
  const priceShown = pub.price_from_usd !== null && (pub.valid_until === null || pub.valid_until >= today) ? Number(pub.price_from_usd) : null;
  const town = (s: string) => s.split(",")[0].trim();
  const routeLabel = `${town(route.origin)} → ${town(route.destination)}`;

  const { data, error } = await admin
    .from("quote_requests")
    .insert({
      org_id: org.id,
      route_id: pub.route_id,
      route_label: routeLabel,
      price_shown_usd: priceShown,
      cargo: input.cargo,
      packing: input.packing,
      weight_t: input.weightT,
      ready_on: input.readyOn,
      name: input.name,
      company: input.company,
      phone: input.phone,
      email: input.email,
      message: input.message,
      lang: input.lang,
      source: input.source,
      ip_hash: ipHash,
    })
    .select("ref_no")
    .single();
  if (error || !data) {
    console.error("[createQuoteRequest] insert failed:", error?.message);
    return { ok: false, reason: "failed" };
  }
  return { ok: true, saved: { orgId: org.id, companyName: org.legal_name || org.name, ref: quoteRef(data.ref_no), routeLabel, priceShownUsd: priceShown } };
}
