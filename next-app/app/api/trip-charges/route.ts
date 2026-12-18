import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_RECORD_CHARGES } from "@/lib/auth/permissions";
import { chargeFields } from "./fields";

// Record an extra charge on a trip (Cost docket -> Extra charges). It waits
// for the customer's OK unless that's given with it (agreed: true).
export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_RECORD_CHARGES.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const { data: trip } = await ctx.admin.from("trips").select("id").eq("id", body.tripId).eq("org_id", ctx.orgId).maybeSingle();
  if (!trip) {
    return NextResponse.json({ error: "trip not found" }, { status: 404 });
  }

  const fields = chargeFields(body);
  if ("error" in fields) {
    return NextResponse.json({ error: fields.error }, { status: 400 });
  }
  if (fields.values.cost_id) {
    const { data: cost } = await ctx.admin.from("trip_costs").select("id").eq("id", fields.values.cost_id).eq("trip_id", trip.id).eq("org_id", ctx.orgId).maybeSingle();
    if (!cost) {
      return NextResponse.json({ error: "that cost isn't on this trip" }, { status: 400 });
    }
  }

  const agreed = body.agreed === true;
  const { data, error } = await ctx.admin
    .from("trip_charges")
    .insert({
      org_id: ctx.orgId,
      trip_id: trip.id,
      ...fields.values,
      created_by: ctx.userId,
      agreed_at: agreed ? new Date().toISOString() : null,
      agreed_by: agreed ? ctx.userId : null,
      agreed_ref: agreed ? String(body.agreedRef ?? "").trim() || null : null,
    })
    .select("id")
    .single();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ id: data.id });
}
