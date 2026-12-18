import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_RECORD_CHARGES } from "@/lib/auth/permissions";
import { chargeFields } from "../fields";

// Change an extra charge, record the customer's OK for it (agreed: true,
// with their reference) or take it back (agreed: false). Not once it's on
// an invoice: cancel the invoice first.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_RECORD_CHARGES.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const { id } = await params;
  const { data: charge } = await ctx.admin.from("trip_charges").select("id, trip_id, invoice_id").eq("id", id).eq("org_id", ctx.orgId).maybeSingle();
  if (!charge) {
    return NextResponse.json({ error: "extra charge not found" }, { status: 404 });
  }
  if (charge.invoice_id) {
    return NextResponse.json({ error: "it's on an invoice — cancel the invoice to change it" }, { status: 409 });
  }

  const body = await request.json().catch(() => ({}));
  const update: Record<string, unknown> = {};
  if (body.kind !== undefined) {
    const fields = chargeFields(body);
    if ("error" in fields) {
      return NextResponse.json({ error: fields.error }, { status: 400 });
    }
    if (fields.values.cost_id) {
      const { data: cost } = await ctx.admin.from("trip_costs").select("id").eq("id", fields.values.cost_id).eq("trip_id", charge.trip_id).eq("org_id", ctx.orgId).maybeSingle();
      if (!cost) {
        return NextResponse.json({ error: "that cost isn't on this trip" }, { status: 400 });
      }
    }
    Object.assign(update, fields.values);
  }
  if (body.agreed === true) {
    update.agreed_at = new Date().toISOString();
    update.agreed_by = ctx.userId;
    update.agreed_ref = String(body.agreedRef ?? "").trim().slice(0, 200) || null;
  } else if (body.agreed === false) {
    update.agreed_at = null;
    update.agreed_by = null;
    update.agreed_ref = null;
  }
  if (!Object.keys(update).length) {
    return NextResponse.json({ error: "nothing to change" }, { status: 400 });
  }

  // Only while it's still off any invoice (a raise could be under way).
  const { data, error } = await ctx.admin.from("trip_charges").update(update).eq("id", id).eq("org_id", ctx.orgId).is("invoice_id", null).select("id");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (!data?.length) {
    return NextResponse.json({ error: "it's on an invoice — cancel the invoice to change it" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_RECORD_CHARGES.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const { id } = await params;
  const { data, error } = await ctx.admin.from("trip_charges").delete().eq("id", id).eq("org_id", ctx.orgId).is("invoice_id", null).select("id");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (!data?.length) {
    return NextResponse.json({ error: "not found, or on an invoice — cancel the invoice first" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
