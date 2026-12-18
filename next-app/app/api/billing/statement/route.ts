import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { allRows, chunks } from "@/lib/reports/rows";

// A customer's statement (Billing -> Customers): every invoice raised to
// them that isn't cancelled, each with its trips and trucks, and every
// payment received on those invoices. The page works out the balance
// brought forward, the running balance and what's late for the dates it
// shows; removed payments are gone from payments, so they're left out too.
export async function GET(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }

  const customerId = new URL(request.url).searchParams.get("customerId");
  if (!customerId || !/^[0-9a-f-]{36}$/i.test(customerId)) {
    return NextResponse.json({ error: "customerId is required" }, { status: 400 });
  }

  // The customer (in this company) and their invoices, together.
  const [{ data: customer }, invoices] = await Promise.all([
    ctx.admin
      .from("customers")
      .select("id, name, country, tpin, contact_email, payment_days, payment_terms")
      .eq("id", customerId)
      .eq("org_id", ctx.orgId)
      .maybeSingle(),
    allRows<{
      id: string;
      invoice_no: string;
      invoice_type: string;
      issued_on: string;
      due_on: string;
      total_due: number;
      currency: string;
      period_start: string | null;
      period_end: string | null;
    }>((lo, hi) =>
      ctx.admin
        .from("invoices")
        .select("id, invoice_no, invoice_type, issued_on, due_on, total_due, currency, period_start, period_end")
        .eq("org_id", ctx.orgId)
        .eq("customer_id", customerId)
        .neq("status", "cancelled")
        .order("issued_on")
        .order("invoice_no")
        .range(lo, hi) as never,
    ),
  ]);
  if (!customer) {
    return NextResponse.json({ error: "customer not found" }, { status: 404 });
  }
  if (invoices.error) {
    return NextResponse.json({ error: invoices.error }, { status: 500 });
  }

  // Their lines' trips and payments, a hundred invoices at a time so no
  // filter outgrows a request.
  const ids = invoices.rows.map((i) => i.id);
  const [lineBatches, paymentBatches] = await Promise.all([
    Promise.all(chunks(ids).map((batch) => ctx.admin.from("invoice_lines").select("invoice_id, trip_id").eq("org_id", ctx.orgId).in("invoice_id", batch))),
    Promise.all(
      chunks(ids).map((batch) =>
        ctx.admin
          .from("payments")
          .select("id, invoice_id, amount, currency, received_on, method, reference")
          .eq("org_id", ctx.orgId)
          .in("invoice_id", batch),
      ),
    ),
  ]);
  if ([...lineBatches, ...paymentBatches].some((r) => r.error)) {
    return NextResponse.json({ error: "couldn't load the statement" }, { status: 500 });
  }
  const lines = lineBatches.flatMap((r) => (r.data ?? []) as { invoice_id: string; trip_id: string | null }[]);
  const payments = paymentBatches
    .flatMap((r) => (r.data ?? []) as { id: string; invoice_id: string; amount: number; currency: string; received_on: string; method: string | null; reference: string | null }[])
    .sort((a, b) => a.received_on.localeCompare(b.received_on) || a.id.localeCompare(b.id));

  const tripIds = [...new Set(lines.map((l) => l.trip_id).filter((x): x is string => !!x))];
  const tripBatches = await Promise.all(
    chunks(tripIds).map((batch) => ctx.admin.from("trip_board").select("trip_id, trip_no, fleet_no, horse_reg").eq("org_id", ctx.orgId).in("trip_id", batch)),
  );
  const trips = new Map(
    tripBatches.flatMap((r) => (r.data ?? []) as { trip_id: string; trip_no: string; fleet_no: string | null; horse_reg: string | null }[]).map((t) => [t.trip_id, t]),
  );

  return NextResponse.json({
    customer,
    invoices: invoices.rows.map((i) => {
      const onIt = lines.filter((l) => l.invoice_id === i.id && l.trip_id).map((l) => trips.get(l.trip_id!)).filter((t): t is NonNullable<typeof t> => !!t);
      return {
        ...i,
        total_due: Number(i.total_due),
        trips: onIt.map((t) => ({ trip_no: t.trip_no, truck: t.fleet_no || t.horse_reg || null })),
      };
    }),
    payments: payments.map((p) => ({ ...p, amount: Number(p.amount) })),
  });
}
