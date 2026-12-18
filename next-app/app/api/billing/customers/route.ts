import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { allRows, chunks } from "@/lib/reports/rows";

// Billing -> Customers: each customer's last payment (the day, and how much
// came in that day), and whose each unpaid invoice is. What they owe comes
// from the shared data's invoice_ar, which names the customer but has no id
// for it (two customers can share a name).
export async function GET() {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }

  // Every payment's invoice and customer: payments has no customer of its
  // own, so its invoice is joined (inner, scoped to this company).
  // The unpaid invoices are looked up at the same time (whose they are, below).
  const [{ rows, error }, open] = await Promise.all([
    allRows<{ amount: number; currency: string; received_on: string; invoices: { customer_id: string } | null }>((lo, hi) =>
      ctx.admin
        .from("payments")
        .select("amount, currency, received_on, invoices!inner(customer_id)")
        .eq("org_id", ctx.orgId)
        .order("received_on", { ascending: false })
        .order("id")
        .range(lo, hi) as never,
    ),
    allRows<{ id: string }>((lo, hi) =>
      ctx.admin.from("invoice_ar").select("id").eq("org_id", ctx.orgId).gt("outstanding", 0).order("id").range(lo, hi) as never,
    ),
  ]);
  if (error) {
    return NextResponse.json({ error }, { status: 500 });
  }

  // The latest day each customer paid, with the total of that day's
  // payments in each currency.
  const last = new Map<string, { received_on: string; amounts: Record<string, number> }>();
  for (const p of rows) {
    const cid = p.invoices?.customer_id;
    if (!cid) continue;
    const seen = last.get(cid);
    if (seen && seen.received_on !== p.received_on) continue;
    const row = seen ?? { received_on: p.received_on, amounts: {} };
    row.amounts[p.currency] = Math.round(((row.amounts[p.currency] ?? 0) + Number(p.amount)) * 100) / 100;
    last.set(cid, row);
  }

  // The unpaid invoices' customers: few, so looked up by id.
  const owners = await Promise.all(
    chunks(open.rows.map((r) => r.id)).map((batch) => ctx.admin.from("invoices").select("id, customer_id").eq("org_id", ctx.orgId).in("id", batch)),
  );
  if (open.error || owners.some((r) => r.error)) {
    return NextResponse.json({ error: "couldn't load the customers' balances" }, { status: 500 });
  }

  return NextResponse.json({
    lastPayments: [...last.entries()].map(([customer_id, v]) => ({ customer_id, ...v })),
    invoiceCustomer: Object.fromEntries(owners.flatMap((r) => (r.data ?? []) as { id: string; customer_id: string }[]).map((i) => [i.id, i.customer_id])),
  });
}
