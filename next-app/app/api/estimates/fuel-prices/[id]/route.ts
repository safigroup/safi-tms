import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL } from "@/lib/auth/permissions";
import { today } from "@/lib/format";
import { refreshEstimates } from "@/lib/estimates/store";

// Take back a fuel price the company entered (an official one can't be).
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_EDIT_COMMERCIAL.has(ctx.role)) {
    return NextResponse.json({ error: "Only an owner, admin or finance can change fuel prices." }, { status: 403 });
  }
  const { id } = await params;
  const { data, error } = await ctx.admin.from("fuel_prices").delete().eq("id", id).eq("org_id", ctx.orgId).select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  if (!data?.length) return NextResponse.json({ error: "That price wasn't found." }, { status: 404 });
  await refreshEstimates(ctx.admin, ctx.orgId, today(ctx.timeZone));
  return NextResponse.json({ ok: true });
}
