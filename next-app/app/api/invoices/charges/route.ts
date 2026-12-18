import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_BILLING } from "@/lib/auth/permissions";
import { logEvent } from "@/lib/auditLog";

// An Extra charges invoice for a trip: its agreed charges picked in
// Billing's Raise pop-up (raise_charges_invoice).
export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_BILLING.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const { tripId, chargeIds, issuedOn } = await request.json().catch(() => ({}));
  if (issuedOn != null && !/^\d{4}-\d{2}-\d{2}$/.test(issuedOn)) {
    return NextResponse.json({ error: "Pick a valid issue date." }, { status: 400 });
  }
  if (!Array.isArray(chargeIds) || !chargeIds.length) {
    return NextResponse.json({ error: "Pick at least one extra charge." }, { status: 400 });
  }

  const { data, error } = await ctx.admin.rpc("raise_charges_invoice", {
    p_trip: tripId,
    p_charges: chargeIds,
    p_org: ctx.orgId,
    p_user: ctx.userId,
    p_issued_on: issuedOn || null,
  });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  // Who raised it, for the invoice's history.
  await logEvent(ctx.admin, ctx.orgId, "invoices", data, ctx.userId, "invoice raised", null, null);

  return NextResponse.json({ id: data });
}
