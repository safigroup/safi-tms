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
  trailer_reg: string | null;
  commodity: string | null;
  container_no: string | null;
  actual_load_date: string | null;
  actual_delivery_at: string | null;
  revenue_usd: number;
  invoiced_before: number;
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
    const [board, earlier] = await Promise.all([
      ctx.admin
        .from("trip_board")
        .select("trip_id, trip_no, origin, destination, route, fleet_no, horse_reg, trailer_reg, commodity, container_no, actual_load_date, actual_delivery_at, revenue_usd")
        .eq("org_id", ctx.orgId)
        .in("trip_id", tripIds),
      ctx.admin
        .from("invoice_lines")
        .select("trip_id, line_total, invoices!inner(id, status, created_at)")
        .eq("org_id", ctx.orgId)
        .in("trip_id", tripIds)
        .neq("invoices.status", "cancelled")
        .lt("invoices.created_at", invoice.created_at),
    ]);
    for (const b of (board.data ?? []) as Omit<LineTrip, "invoiced_before">[]) trips[b.trip_id] = { ...b, invoiced_before: 0 };
    for (const l of (earlier.data ?? []) as { trip_id: string; line_total: number }[]) {
      if (trips[l.trip_id]) trips[l.trip_id].invoiced_before += Number(l.line_total);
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
