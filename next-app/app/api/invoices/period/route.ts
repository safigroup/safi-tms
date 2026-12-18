import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_BILLING } from "@/lib/auth/permissions";
import { logEvent } from "@/lib/auditLog";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_START = /^\d{4}-\d{2}-(01|16)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One invoice for a customer billed by period (Billing -> To invoice): a
// month, or for bi-weekly customers the 1st-15th or the 16th to the month's
// end, named by its first day. Wraps raise_period_invoice(), which checks
// the period fits the customer and every trip (the customer's, delivered by
// the period's end, POD in hand, one currency, not already fully invoiced),
// works out each line and dates the invoice; this route authenticates and
// passes the choice on. issuedOn is optional; omitted, the invoice is dated
// the period's last day (or later if a POD on it came in after that), never
// after today.
export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_BILLING.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const { customerId, periodStart, tripIds, issuedOn, chargeIds } = body as { customerId?: unknown; periodStart?: unknown; tripIds?: unknown; issuedOn?: unknown; chargeIds?: unknown };
  if (typeof customerId !== "string" || !UUID.test(customerId)) {
    return NextResponse.json({ error: "Pick the customer." }, { status: 400 });
  }
  if (typeof periodStart !== "string" || !PERIOD_START.test(periodStart)) {
    return NextResponse.json({ error: "Pick the period to invoice." }, { status: 400 });
  }
  if (!Array.isArray(tripIds) || !tripIds.length || tripIds.length > 500 || !tripIds.every((id) => typeof id === "string" && UUID.test(id))) {
    return NextResponse.json({ error: "Pick at least one trip to invoice." }, { status: 400 });
  }
  // The customer's agreed extra charges to put on it too (optional).
  if (chargeIds != null && (!Array.isArray(chargeIds) || chargeIds.length > 500 || !chargeIds.every((id) => typeof id === "string" && UUID.test(id)))) {
    return NextResponse.json({ error: "Pick the extra charges again." }, { status: 400 });
  }
  if (issuedOn != null && issuedOn !== "" && (typeof issuedOn !== "string" || !DAY.test(issuedOn))) {
    return NextResponse.json({ error: "Pick a valid issue date." }, { status: 400 });
  }

  const { data, error } = await ctx.admin.rpc("raise_period_invoice", {
    p_customer: customerId,
    p_start: periodStart,
    p_trips: tripIds,
    p_org: ctx.orgId,
    p_user: ctx.userId,
    p_issued_on: issuedOn || null,
    p_charges: Array.isArray(chargeIds) && chargeIds.length ? chargeIds : null,
  });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  // Who raised it, for the invoice's history.
  await logEvent(ctx.admin, ctx.orgId, "invoices", data, ctx.userId, "invoice raised", null, null);

  return NextResponse.json({ id: data });
}
