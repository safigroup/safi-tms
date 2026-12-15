import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL } from "@/lib/auth/permissions";
import { quotePageTag } from "@/lib/quotes/public";
import { routeSlug } from "@/lib/quotes/stats";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

type Line = { routeId?: unknown; shown?: unknown; priceFromUsd?: unknown; validUntil?: unknown };

// What the public quote page shows: whether it's on, and for each route
// whether it's listed, its "from" price per truck (none: "on request") and
// the date that price holds to. Owner, admin and finance. The page is
// refreshed at once.
export async function PUT(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_EDIT_COMMERCIAL.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const { data: org } = await ctx.admin.from("organizations").select("quote_slug").eq("id", ctx.orgId).single();
  if (!org?.quote_slug) {
    return NextResponse.json({ error: "This company has no quote page yet." }, { status: 404 });
  }
  const body = await request.json().catch(() => null);
  const lines: Line[] = Array.isArray(body?.routes) ? body.routes : [];

  const { data: routes } = await ctx.admin.from("routes").select("id, origin, destination").eq("org_id", ctx.orgId);
  const byId = new Map((routes ?? []).map((r) => [r.id, r]));
  const { data: existing } = await ctx.admin.from("published_routes").select("route_id, slug").eq("org_id", ctx.orgId);
  const slugOf = new Map((existing ?? []).map((p) => [p.route_id, p.slug]));
  const taken = new Set((existing ?? []).map((p) => p.slug));

  const rows = [];
  for (const l of lines) {
    const r = typeof l.routeId === "string" ? byId.get(l.routeId) : undefined;
    if (!r) return NextResponse.json({ error: "A route wasn't found; refresh and try again." }, { status: 400 });
    const label = `${r.origin.split(",")[0].trim()} → ${r.destination.split(",")[0].trim()}`;
    const price = l.priceFromUsd === null || l.priceFromUsd === "" || l.priceFromUsd === undefined ? null : Number(l.priceFromUsd);
    if (price !== null && (!Number.isFinite(price) || price <= 0 || price > 1_000_000)) {
      return NextResponse.json({ error: `${label}: enter a price in USD above zero, or leave it empty for "on request".` }, { status: 400 });
    }
    const validUntil = typeof l.validUntil === "string" && DATE.test(l.validUntil) ? l.validUntil : null;
    if (price !== null && !validUntil) {
      return NextResponse.json({ error: `${label}: say how long the price holds (valid until).` }, { status: 400 });
    }
    // A route keeps its address once it has one; a new one gets the two
    // towns' names, numbered if another route already has them.
    let slug = slugOf.get(r.id);
    if (!slug) {
      const base = routeSlug(r.origin, r.destination);
      slug = base;
      for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
      taken.add(slug);
    }
    rows.push({
      route_id: r.id,
      org_id: ctx.orgId,
      slug,
      shown: l.shown === true,
      price_from_usd: price === null ? null : Math.round(price * 100) / 100,
      valid_until: validUntil,
      updated_by: ctx.userId,
      updated_at: new Date().toISOString(),
    });
  }

  if (rows.length) {
    const { error } = await ctx.admin.from("published_routes").upsert(rows, { onConflict: "route_id" });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (typeof body?.live === "boolean") {
    const { error } = await ctx.admin.from("organizations").update({ quote_live: body.live }).eq("id", ctx.orgId);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }
  revalidateTag(quotePageTag(org.quote_slug), { expire: 0 });
  return NextResponse.json({ ok: true });
}
