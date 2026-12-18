import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { getAuditLog } from "@/lib/auditLog";

// A line's trip, as the invoice's detail and printout show it.
type LineTrip = {
  trip_id: string;
  trip_no: string;
  origin: string;
  destination: string;
  route: string;
  fleet_no: string | null;
  horse_reg: string | null;
  // The trailer that went on the trip (recorded when it started loading).
  trailer_reg: string | null;
  driver: string | null;
  commodity: string | null;
  container_no: string | null;
  actual_load_date: string | null;
  actual_delivery_at: string | null;
  revenue_usd: number;
  invoiced_before: number;
  // A per-trip invoice's printout: every stage invoiced for the trip so far
  // (this invoice included, cancelled ones left out), with what has been
  // received on each. Left empty on a period invoice.
  account: TripStage[];
};

export type TripStage = {
  invoice_id: string;
  invoice_no: string;
  stage: string; // invoice_type: "On loading", "On delivery", "monthly"…
  issued_on: string;
  status: string;
  amount: number; // this trip's lines on the invoice
  received: number; // payments on it, this trip's share when it covers several
  last_paid_on: string | null;
  this_invoice: boolean;
};

type StageLine = {
  trip_id: string;
  line_total: number;
  invoices: {
    id: string;
    invoice_no: string;
    invoice_type: string;
    issued_on: string;
    status: string;
    subtotal: number;
    created_at: string;
    payments: { amount: number; received_on: string }[];
  };
};

// Bundles printInvoice()'s three queries plus billInvoice()'s payments
// list (index.html) into one route. invoice_lines has no org_id column of
// its own, so the pattern here is verify-parent-then-fetch-children: the
// invoice lookup is org-scoped, and only once that confirms ownership do
// the lines/payments queries (scoped by invoice_id alone) run -- an
// invoice_id a route handler never independently verified would let
// invoice_lines leak across orgs, the same class of gap flagged for
// invoice_lines in the migration plan.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }

  const { id } = await params;

  const { data: invoice } = await ctx.admin
    .from("invoices")
    .select("*, customers(name,country,tpin,contact_email,payment_terms)")
    .eq("id", id)
    .eq("org_id", ctx.orgId)
    .maybeSingle();
  if (!invoice) {
    return NextResponse.json({ error: "invoice not found" }, { status: 404 });
  }

  const [lines, payments, history] = await Promise.all([
    ctx.admin.from("invoice_lines").select("*").eq("invoice_id", id),
    ctx.admin.from("payments").select("*").eq("invoice_id", id).order("received_on"),
    getAuditLog(ctx.admin, ctx.orgId, "invoices", id),
  ]);

  // Each line's trip, for an invoice covering several (a monthly one): what
  // the trip was, and what of it was invoiced before this invoice (an
  // advance), so the printout can show freight, earlier and balance.
  const tripIds = [...new Set((lines.data ?? []).map((l: { trip_id: string | null }) => l.trip_id).filter((x): x is string => !!x))];
  const trips: Record<string, LineTrip> = {};
  if (tripIds.length) {
    const [board, earlier, stageLines] = await Promise.all([
      ctx.admin
        .from("trip_board")
        .select("trip_id, trip_no, origin, destination, route, fleet_no, horse_reg, trailer_reg, driver, commodity, container_no, actual_load_date, actual_delivery_at, revenue_usd")
        .eq("org_id", ctx.orgId)
        .in("trip_id", tripIds),
      ctx.admin
        .from("invoice_lines")
        .select("trip_id, line_total, invoices!inner(id, status, created_at)")
        .eq("org_id", ctx.orgId)
        .in("trip_id", tripIds)
        .neq("invoices.status", "cancelled")
        .lt("invoices.created_at", invoice.created_at),
      // A per-trip invoice (a stage: on loading, on delivery…) prints the
      // trip's account: each stage invoiced for it, with what has been
      // received on each, and the balance left to pay.
      invoice.period_start
        ? Promise.resolve({ data: [] })
        : ctx.admin
            .from("invoice_lines")
            .select("trip_id, line_total, invoices!inner(id, invoice_no, invoice_type, issued_on, status, subtotal, created_at, payments(amount, received_on))")
            .eq("org_id", ctx.orgId)
            .in("trip_id", tripIds)
            .neq("invoices.status", "cancelled"),
    ]);
    for (const b of (board.data ?? []) as Omit<LineTrip, "invoiced_before" | "account">[]) trips[b.trip_id] = { ...b, invoiced_before: 0, account: [] };
    for (const l of (earlier.data ?? []) as { trip_id: string; line_total: number }[]) {
      if (trips[l.trip_id]) trips[l.trip_id].invoiced_before += Number(l.line_total);
    }

    // The trip's account (per-trip invoices only; empty on a period one).
    const stages = (stageLines.data ?? []) as unknown as StageLine[];
    const paid = new Map<string, { sum: number; last: string | null }>();
    for (const l of stages) {
      if (paid.has(l.invoices.id)) continue;
      paid.set(l.invoices.id, {
        sum: (l.invoices.payments ?? []).reduce((sum, p) => sum + Number(p.amount), 0),
        last: (l.invoices.payments ?? []).map((p) => p.received_on).sort().at(-1) ?? null,
      });
    }
    const cents = (n: number) => Math.round(n * 100) / 100;
    for (const tripId of tripIds) {
      const trip = trips[tripId];
      if (!trip) continue;
      const byInvoice = new Map<string, TripStage>();
      const raisedAt = new Map<string, string>();
      for (const l of stages.filter((x) => x.trip_id === tripId)) {
        const inv = l.invoices;
        const row = byInvoice.get(inv.id) ?? {
          invoice_id: inv.id,
          invoice_no: inv.invoice_no,
          stage: inv.invoice_type,
          issued_on: inv.issued_on,
          status: inv.status,
          amount: 0,
          received: 0,
          last_paid_on: null,
          this_invoice: inv.id === invoice.id,
        };
        raisedAt.set(inv.id, inv.created_at);
        row.amount += Number(l.line_total);
        byInvoice.set(inv.id, row);
      }
      // Oldest first: by the day issued, then the order they were raised.
      trip.account = [...byInvoice.values()]
        .sort((a, b) => a.issued_on.localeCompare(b.issued_on) || (raisedAt.get(a.invoice_id) ?? "").localeCompare(raisedAt.get(b.invoice_id) ?? ""))
        .map((row) => {
          // An invoice covering several trips: this trip's share of what was
          // received on it, never more than its line.
          const p = paid.get(row.invoice_id);
          const subtotal = Number(stages.find((x) => x.invoices.id === row.invoice_id)?.invoices.subtotal ?? row.amount);
          const share = subtotal > 0 ? row.amount / subtotal : 1;
          return {
            ...row,
            amount: cents(row.amount),
            received: cents(Math.min(row.amount, (p?.sum ?? 0) * share)),
            last_paid_on: p?.last ?? null,
          };
        });
    }
  }

  // A trip per line, in the order they were delivered (then by trip number).
  const delivered = (l: { trip_id: string | null }) => (l.trip_id && trips[l.trip_id]?.actual_delivery_at) || "";
  const sortedLines = (lines.data ?? []).slice().sort((a, b) =>
    delivered(a).localeCompare(delivered(b)) || (trips[a.trip_id]?.trip_no ?? "").localeCompare(trips[b.trip_id]?.trip_no ?? ""),
  );

  return NextResponse.json({
    invoice,
    lines: sortedLines,
    trips,
    payments: payments.data ?? [],
    // Payments removed by remove_payment(): what it was, then the reason.
    removedPayments: history.entries
      .filter((e) => e.field === "payment removed")
      .map((e) => ({ payment: e.old_value, reason: e.new_value, by: e.edited_by_email, at: e.edited_at })),
  });
}
