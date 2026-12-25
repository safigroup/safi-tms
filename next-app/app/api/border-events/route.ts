import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_TRIPS } from "@/lib/auth/permissions";
import { applyLoggedAt, checkLoggedAt, readLoggedAt, type LoggedStep } from "@/lib/trips/loggedAt";

// A truck arriving at or clearing a border. Body: { tripId, kind
// ("arrival" | "cleared"), location }, and optionally { at, timeZone } when
// it happened earlier than now (the Board's "When? Earlier").
export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_TRIPS.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const { tripId, kind, location } = body ?? {};
  if (typeof tripId !== "string" || (kind !== "arrival" && kind !== "cleared") || typeof location !== "string" || !location.trim()) {
    return NextResponse.json({ error: "Say which trip, which border and whether it arrived or cleared." }, { status: 400 });
  }
  const when = readLoggedAt(body);
  if (when === undefined) {
    return NextResponse.json({ error: "That time isn't valid." }, { status: 400 });
  }
  const step: LoggedStep = { kind: "border", type: kind, location };
  if (when) {
    const why = await checkLoggedAt(ctx, tripId, step, when.at, when.timeZone);
    if (why) return NextResponse.json({ error: why }, { status: 400 });
  }

  const { error } = await ctx.admin.rpc("log_border_event", {
    p_trip: tripId,
    p_kind: kind,
    p_location: location,
    p_org: ctx.orgId,
    p_user: ctx.userId,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  const warning = when ? await applyLoggedAt(ctx, tripId, step, when.at, when.timeZone) : null;
  return NextResponse.json({ ok: true, warning });
}
