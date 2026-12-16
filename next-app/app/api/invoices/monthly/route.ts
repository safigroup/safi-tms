import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_BILLING } from "@/lib/auth/permissions";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}-01$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One invoice for a monthly-billed customer's month (Billing -> Monthly).
// Wraps raise_monthly_invoice(), which checks every trip (the customer's,
// delivered by the month's end, POD in hand, one currency, not already
// fully invoiced), works out each line and dates the invoice; this route
// authenticates and passes the choice on. issuedOn is optional; omitted,
// the invoice is dated the month's last day (or later if a POD on it came
// in after that), never after today.
export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_BILLING.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const { customerId, month, tripIds, issuedOn } = body as { customerId?: unknown; month?: unknown; tripIds?: unknown; issuedOn?: unknown };
  if (typeof customerId !== "string" || !UUID.test(customerId)) {
    return NextResponse.json({ error: "Pick the customer." }, { status: 400 });
  }
  if (typeof month !== "string" || !MONTH.test(month)) {
    return NextResponse.json({ error: "Pick the month to invoice." }, { status: 400 });
  }
  if (!Array.isArray(tripIds) || !tripIds.length || tripIds.length > 500 || !tripIds.every((id) => typeof id === "string" && UUID.test(id))) {
    return NextResponse.json({ error: "Pick at least one trip to invoice." }, { status: 400 });
  }
  if (issuedOn != null && issuedOn !== "" && (typeof issuedOn !== "string" || !DAY.test(issuedOn))) {
    return NextResponse.json({ error: "Pick a valid issue date." }, { status: 400 });
  }

  const { data, error } = await ctx.admin.rpc("raise_monthly_invoice", {
    p_customer: customerId,
    p_month: month,
    p_trips: tripIds,
    p_org: ctx.orgId,
    p_user: ctx.userId,
    p_issued_on: issuedOn || null,
  });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ id: data });
}
