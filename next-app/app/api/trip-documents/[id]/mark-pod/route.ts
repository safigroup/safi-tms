import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_TRIPS } from "@/lib/auth/permissions";
import { applyLoggedAt, checkLoggedAt, readLoggedAt, type LoggedStep } from "@/lib/trips/loggedAt";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_TRIPS.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const { id } = await params;
  const body = await request.json().catch(() => null);
  const tripId = body?.tripId;
  if (typeof tripId !== "string") {
    return NextResponse.json({ error: "Say which trip." }, { status: 400 });
  }
  // Optionally when it came in, if earlier than now (the Board's "When?").
  const when = readLoggedAt(body);
  if (when === undefined) {
    return NextResponse.json({ error: "That time isn't valid." }, { status: 400 });
  }
  const step: LoggedStep = { kind: "status", to: "pod_received" };
  if (when) {
    const why = await checkLoggedAt(ctx, tripId, step, when.at, when.timeZone);
    if (why) return NextResponse.json({ error: why }, { status: 400 });
  }

  const { error } = await ctx.admin.rpc("mark_pod_received", {
    p_doc: id,
    p_trip: tripId,
    p_org: ctx.orgId,
    p_user: ctx.userId,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  const warning = when ? await applyLoggedAt(ctx, tripId, step, when.at, when.timeZone) : null;
  return NextResponse.json({ ok: true, warning });
}
