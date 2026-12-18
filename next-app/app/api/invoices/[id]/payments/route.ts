import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_BILLING } from "@/lib/auth/permissions";
import { requestedCashAccount } from "@/lib/cashbook/server";
import { logEvent } from "@/lib/auditLog";

// Ports pay() (index.html). Currency is the invoice's own currency, not a
// client-supplied value -- looked up server-side from the org-scoped
// invoice row rather than trusted from the request body.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_BILLING.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const { id } = await params;
  const body = await request.json();
  const amt = Number(body.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    return NextResponse.json({ error: "Enter an amount greater than zero." }, { status: 400 });
  }

  const { data: invoice } = await ctx.admin
    .from("invoices")
    .select("id, currency")
    .eq("id", id)
    .eq("org_id", ctx.orgId)
    .maybeSingle();
  if (!invoice) {
    return NextResponse.json({ error: "invoice not found" }, { status: 404 });
  }

  const { data: payment, error } = await ctx.admin.from("payments").insert({
    org_id: ctx.orgId,
    invoice_id: id,
    amount: amt,
    currency: invoice.currency,
    received_on: body.receivedOn,
    method: body.method,
    reference: body.reference?.trim() || null,
    cash_account_id: requestedCashAccount(ctx.role, body.cashAccountId),
  }).select("id").single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  // Who recorded it, for the invoice's history (matched to the payment by id).
  await logEvent(ctx.admin, ctx.orgId, "invoices", id, ctx.userId, "payment recorded", payment.id, null);

  return NextResponse.json({ ok: true });
}
