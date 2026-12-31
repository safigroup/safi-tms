import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_SHARE_TRACKING } from "@/lib/auth/permissions";

// A trip's tracking link for its customer (app/t/<token>, Board -> Share
// tracking). GET: the live link, if there is one. POST: makes one (or
// returns the live one); POST { lang } opens it in that language. PATCH
// { showDriver?, showPlates?, showPod?, lang? }: what it shows, and the
// language it opens in ("en" or "fr"). DELETE: stops it -- the page then says it has ended, and
// sharing again makes a new link.
type Link = {
  id: string;
  token: string;
  show_driver: boolean;
  show_plates: boolean;
  show_pod: boolean;
  lang: "en" | "fr" | null;
  created_at: string;
  views: number;
  last_viewed_at: string | null;
};
const COLUMNS = "id, token, show_driver, show_plates, show_pod, lang, created_at, views, last_viewed_at";
const LANGS = new Set(["en", "fr"]);

const out = (l: Link | null) =>
  l
    ? {
        token: l.token,
        showDriver: l.show_driver,
        showPlates: l.show_plates,
        showPod: l.show_pod,
        lang: l.lang,
        createdAt: l.created_at,
        views: l.views,
        lastViewedAt: l.last_viewed_at,
      }
    : null;

async function context(params: Promise<{ id: string }>, write: boolean) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) return { error: NextResponse.json({ error: ctx.reason }, { status: ctx.status }) } as const;
  if (write && !CAN_SHARE_TRACKING.has(ctx.role)) return { error: NextResponse.json({ error: "not permitted" }, { status: 403 }) } as const;
  const { id } = await params;
  const { data: trip } = await ctx.admin.from("trip_board").select("trip_id, actual_delivery_at").eq("trip_id", id).eq("org_id", ctx.orgId).maybeSingle();
  if (!trip) return { error: NextResponse.json({ error: "trip not found" }, { status: 404 }) } as const;
  const live = async () => {
    const { data } = await ctx.admin.from("trip_links").select(COLUMNS).eq("trip_id", id).eq("org_id", ctx.orgId).is("stopped_at", null).maybeSingle();
    return (data as Link | null) ?? null;
  };
  return { ctx, id, trip, live } as const;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await context(params, false);
  if ("error" in c) return c.error;
  return NextResponse.json({ link: out(await c.live()), deliveredAt: c.trip.actual_delivery_at, canShare: CAN_SHARE_TRACKING.has(c.ctx.role) });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await context(params, true);
  if ("error" in c) return c.error;
  const deliveredAt = c.trip.actual_delivery_at;
  const body = await request.json().catch(() => null);
  const lang = typeof body?.lang === "string" && LANGS.has(body.lang) ? body.lang : null;
  const had = await c.live();
  if (had) return NextResponse.json({ link: out(had), deliveredAt });
  const { data, error } = await c.ctx.admin
    .from("trip_links")
    .insert({ org_id: c.ctx.orgId, trip_id: c.id, token: randomBytes(12).toString("base64url"), created_by: c.ctx.userId, lang })
    .select(COLUMNS)
    .single();
  if (error) {
    // Two people sharing at once: the other one's link stands.
    const again = await c.live();
    if (again) return NextResponse.json({ link: out(again), deliveredAt });
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ link: out(data as Link), deliveredAt });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await context(params, true);
  if ("error" in c) return c.error;
  const body = await request.json().catch(() => null);
  const patch: Record<string, boolean | string | null> = {};
  if (body && "lang" in body) {
    if (body.lang !== null && !(typeof body.lang === "string" && LANGS.has(body.lang))) {
      return NextResponse.json({ error: "The language must be en or fr." }, { status: 400 });
    }
    patch.lang = body.lang;
  }
  for (const [k, col] of [["showDriver", "show_driver"], ["showPlates", "show_plates"], ["showPod", "show_pod"]] as const) {
    if (body && k in body) {
      if (typeof body[k] !== "boolean") return NextResponse.json({ error: `${k} must be true or false.` }, { status: 400 });
      patch[col] = body[k];
    }
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
  const had = await c.live();
  if (!had) return NextResponse.json({ error: "This trip isn't being shared." }, { status: 404 });
  const { data, error } = await c.ctx.admin.from("trip_links").update(patch).eq("id", had.id).eq("org_id", c.ctx.orgId).select(COLUMNS).single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ link: out(data as Link) });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await context(params, true);
  if ("error" in c) return c.error;
  const had = await c.live();
  if (!had) return NextResponse.json({ ok: true });
  const { error } = await c.ctx.admin.from("trip_links").update({ stopped_at: new Date().toISOString() }).eq("id", had.id).eq("org_id", c.ctx.orgId);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
