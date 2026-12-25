import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_SEE_QUOTE_REQUESTS } from "@/lib/auth/permissions";
import { resolveMilestonesDue, type Milestone } from "@/lib/billing/paymentSchedule";
import { cycleOf, type PeriodTrip } from "@/lib/billing/periodic";
import { dayIn } from "@/lib/format";
import { allRows, chunks } from "@/lib/reports/rows";

// Mirrors the old app's refreshAll() (index.html): the same 9-query
// fan-out, run server-side and org-scoped instead of client-side under
// RLS. Deliberately one combined endpoint, not nine separate ones -- see
// the migration plan for why (every view calls this, and every mutation
// route's client-side follow-up re-calls it, the direct analogue of
// `await refreshAll()`).
export async function GET() {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }

  const { admin, orgId } = ctx;

  // Every row of each list, a page at a time: the API returns at most 1,000
  // rows a request, and a company's trips, invoices and exchange rates all
  // grow past that. Each list is ordered by something unique (the tie-
  // breaker after its own order) so no row is skipped or repeated between
  // pages; the lists are read side by side.
  const list = <T,>(table: string, columns: string, order: [string, { ascending?: boolean; nullsFirst?: boolean }?][]) =>
    allRows<T>((lo, hi) => {
      let q = admin.from(table).select(columns).eq("org_id", orgId);
      for (const [column, opts] of order) q = q.order(column, opts ?? {});
      return q.range(lo, hi) as unknown as PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
    });
  type Row = Record<string, unknown>;
  const [board, billable, ar, fx, customers, routes, trucks, drivers, rateCards, routeBorderPaths, routeCostTemplates, milestones, nonCancelledInvoices, charges, pendingDocs] =
    await Promise.all([
      list<Row>("trip_board", "*", [["actual_load_date", { ascending: false, nullsFirst: true }], ["trip_id"]]),
      list<Row>("billable", "*", [["trip_no", { ascending: false }], ["trip_id"]]),
      list<Row>("invoice_ar", "*", [["issued_on", { ascending: false }], ["id"]]),
      list<Row>("fx_rates", "*", [["effective_on", { ascending: false }], ["id"]]),
      list<Row>("customers", "*", [["name"], ["id"]]),
      list<Row>("routes", "*", [["name"], ["id"]]),
      list<Row>("trucks", "*", [["fleet_no"], ["id"]]),
      list<Row>("drivers", "*", [["full_name"], ["id"]]),
      list<Row>("rate_cards", "*", [["valid_from", { ascending: false }], ["id"]]),
      list<Row>("route_border_paths", "*", [["label"], ["id"]]),
      list<Row>("route_cost_templates", "id, route_id, category, amount, currency, basis", [["route_id"], ["category"], ["id"]]),
      list<Milestone>("payment_milestones", "seq, customer_id, label, pct, amount, requires_pod", [["id"]]),
      // invoices has no trip_id of its own -- that lives on invoice_lines,
      // which has no status of its own -- so this is resolved in two steps
      // (the org-scoped, non-cancelled invoice ids, then their lines),
      // mirroring the verify-parent-then-fetch-children pattern already
      // used in app/api/invoices/[id]/route.ts.
      allRows<{ id: string }>((lo, hi) => admin.from("invoices").select("id").eq("org_id", orgId).neq("status", "cancelled").order("id").range(lo, hi)),
      // Extra charges not invoiced yet (Billing -> To invoice).
      allRows<Row>((lo, hi) =>
        admin
          .from("trip_charges")
          .select("id, trip_id, kind, description, quantity, unit_price, amount, currency, incurred_on, place, cost_id, agreed_at, agreed_ref, invoice_id, created_at")
          .eq("org_id", orgId)
          .is("invoice_id", null)
          .order("created_at")
          .order("id")
          .range(lo, hi),
      ),
      // Papers still to come in, by trip: the Board flags only those due at
      // the trip's stage.
      allRows<{ trip_id: string; doc_type: string }>((lo, hi) =>
        admin.from("trip_documents").select("trip_id, doc_type").eq("org_id", orgId).eq("status", "pending").order("id").range(lo, hi),
      ),
    ]);

  // Their lines, a hundred invoices at a time so the filter never outgrows
  // a request.
  const lineBatches = await Promise.all(
    chunks(nonCancelledInvoices.rows.map((i) => i.id)).map((ids) =>
      allRows<{ id: string; trip_id: string; line_total: number }>((lo, hi) =>
        admin.from("invoice_lines").select("id, trip_id, line_total").in("invoice_id", ids).order("id").range(lo, hi),
      ),
    ),
  );
  const invoicedLines = { rows: lineBatches.flatMap((b) => b.rows), error: lineBatches.find((b) => b.error)?.error ?? null };

  // The public quote page and its requests waiting for a price, for the
  // sidebar (Quote requests and its count).
  let quotes: { slug: string; live: boolean; newRequests: number } | null = null;
  if (CAN_SEE_QUOTE_REQUESTS.has(ctx.role)) {
    const { data: org } = await admin.from("organizations").select("quote_slug, quote_live").eq("id", orgId).single();
    if (org?.quote_slug) {
      const { count } = await admin.from("quote_requests").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("status", "new");
      quotes = { slug: org.quote_slug, live: org.quote_live, newRequests: count ?? 0 };
    }
  }

  const sources = { board, billable, ar, fx, customers, routes, trucks, drivers, rateCards, routeBorderPaths, routeCostTemplates, milestones, invoicedTotals: nonCancelledInvoices, invoicedLines, charges, pendingDocs };
  const fetchErrors = Object.entries(sources)
    .filter(([, r]) => r.error)
    .map(([name]) => name);

  const alreadyInvoicedByTrip = new Map<string, number>();
  for (const l of invoicedLines.rows) {
    alreadyInvoicedByTrip.set(l.trip_id, (alreadyInvoicedByTrip.get(l.trip_id) ?? 0) + Number(l.line_total));
  }

  const allMilestones: Milestone[] = milestones.rows;

  // Customers billed by period (monthly or bi-weekly) have their trips put
  // on one invoice a period: once a trip is delivered, whatever of it isn't
  // invoiced yet is listed for that invoice. Trip by trip, 'monthly' and
  // 'biweekly' customers have nothing to raise and the '_advance' ones only
  // their advances (milestones that don't need the POD) -- the same rule
  // raise_invoice() enforces.
  const billingOf = new Map((customers.rows as { id: string; billing?: string }[]).map((c) => [c.id, c.billing ?? "per_trip"]));
  const day = dayIn(ctx.timeZone);
  const boardById = new Map((board.rows as { trip_id: string; actual_delivery_at: string | null; pod_received_at: string | null }[]).map((b) => [b.trip_id, b]));
  const periodic: PeriodTrip[] = [];
  const billableWithMilestones = (billable.rows as { trip_id: string; customer_id: string; customer: string; status: string; pod_in_hand: boolean; revenue_usd: number }[])
    .map((t) => {
      const billing = billingOf.get(t.customer_id) ?? "per_trip";
      const invoiced = alreadyInvoicedByTrip.get(t.trip_id) ?? 0;
      const due = resolveMilestonesDue(
        allMilestones,
        { customer_id: t.customer_id, status: t.status, pod_in_hand: t.pod_in_hand, revenue_usd: Number(t.revenue_usd) },
        invoiced,
      );
      const cycle = cycleOf(billing);
      if (cycle) {
        const b = boardById.get(t.trip_id);
        const remaining = Math.round((Number(t.revenue_usd) - invoiced) * 100) / 100;
        if (b?.actual_delivery_at && remaining > 0.01) {
          periodic.push({
            trip_id: t.trip_id,
            customer_id: t.customer_id,
            customer: t.customer,
            cycle,
            revenue: Number(t.revenue_usd),
            invoiced,
            remaining,
            pod_in_hand: t.pod_in_hand,
            delivered_on: day(b.actual_delivery_at),
            pod_on: b.pod_received_at ? day(b.pod_received_at) : null,
          });
        }
      }
      const perTrip = !cycle ? due : billing.endsWith("_advance") ? due.filter((m) => !m.requires_pod) : [];
      return { ...t, milestones_due: perTrip };
    })
    .filter((t) => t.milestones_due.length > 0);

  return NextResponse.json({
    fetchErrors,
    role: ctx.role,
    userId: ctx.userId,
    board: board.rows,
    billable: billableWithMilestones,
    periodic,
    // Every payment schedule: the company default (customer_id null) and
    // customers' own, for Admin's lists and pop-ups.
    paymentMilestones: milestones.rows,
    charges: (charges.rows as { quantity: number; unit_price: number; amount: number }[]).map((c) => ({
      ...c,
      quantity: Number(c.quantity),
      unit_price: Number(c.unit_price),
      amount: Number(c.amount),
    })),
    pendingDocs: pendingDocs.rows,
    ar: ar.rows,
    fx: fx.rows,
    customers: customers.rows,
    routes: routes.rows,
    trucks: trucks.rows,
    drivers: drivers.rows,
    rateCards: rateCards.rows,
    routeBorderPaths: routeBorderPaths.rows,
    quotes,
    routeCostTemplates: routeCostTemplates.rows,
  });
}
