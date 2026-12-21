import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL } from "@/lib/auth/permissions";
import { today } from "@/lib/format";
import { refreshEstimates } from "@/lib/estimates/store";

// The company's own figures for the route estimates: the fleet's km per
// litre (there and back), used until trips with every fill's litres
// measure how much fuel a km of route takes. Empty clears it.
export async function PATCH(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_EDIT_COMMERCIAL.has(ctx.role)) {
    return NextResponse.json({ error: "Only an owner, admin or finance can change these." }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const raw = body?.kmPerLitre;
  const kmPerLitre = raw === null || raw === "" || raw === undefined ? null : Number(raw);
  if (kmPerLitre !== null && !(kmPerLitre >= 0.5 && kmPerLitre <= 10)) {
    return NextResponse.json({ error: "A truck's km per litre is between 0.5 and 10." }, { status: 400 });
  }
  const { error } = await ctx.admin
    .from("estimate_settings")
    .upsert({ org_id: ctx.orgId, km_per_litre: kmPerLitre, updated_by: ctx.userId, updated_at: new Date().toISOString() }, { onConflict: "org_id" });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  await refreshEstimates(ctx.admin, ctx.orgId, today(ctx.timeZone));
  return NextResponse.json({ ok: true });
}
