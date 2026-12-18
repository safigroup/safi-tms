import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";

// Mirrors loadTrip() (index.html): trip_costs + trip_documents for one
// trip, plus its trip_allocations for the balance statement. Both tables carry their own org_id, so filtering directly by it
// (alongside trip_id) is the same "tables with their own org_id column"
// pattern as /api/bootstrap, not the verify-parent-first pattern needed
// for tables without one (e.g. invoice_lines).
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }

  const { id } = await params;

  const [costs, documents, allocations, charges] = await Promise.all([
    ctx.admin
      .from("trip_costs")
      .select("*")
      .eq("trip_id", id)
      .eq("org_id", ctx.orgId)
      .order("incurred_on", { ascending: false }),
    ctx.admin
      .from("trip_documents")
      .select("*")
      .eq("trip_id", id)
      .eq("org_id", ctx.orgId)
      .order("doc_type"),
    ctx.admin
      .from("trip_allocations")
      .select("*")
      .eq("trip_id", id)
      .eq("org_id", ctx.orgId)
      .order("allocated_on"),
    // Extra charges passed back to the customer, with the invoice each is on.
    ctx.admin
      .from("trip_charges")
      .select("*, invoices(invoice_no, status)")
      .eq("trip_id", id)
      .eq("org_id", ctx.orgId)
      .order("created_at"),
  ]);

  // Who recorded each customer's OK.
  const agreers = [...new Set((charges.data ?? []).map((c: { agreed_by: string | null }) => c.agreed_by).filter((x): x is string => !!x))];
  const emailOf = new Map<string, string>();
  await Promise.all(
    agreers.map(async (uid) => {
      const { data } = await ctx.admin.auth.admin.getUserById(uid);
      if (data.user) emailOf.set(uid, data.user.email ?? "");
    }),
  );

  return NextResponse.json({
    costs: costs.data ?? [],
    documents: documents.data ?? [],
    allocations: allocations.data ?? [],
    charges: (charges.data ?? []).map((c: Record<string, unknown> & { invoices: { invoice_no: string } | null; agreed_by: string | null }) => {
      const { invoices, agreed_by, created_by: _createdBy, ...rest } = c;
      void _createdBy;
      return {
        ...rest,
        quantity: Number(rest.quantity),
        unit_price: Number(rest.unit_price),
        amount: Number(rest.amount),
        invoice_no: invoices?.invoice_no ?? null,
        agreed_by_email: agreed_by ? emailOf.get(agreed_by) ?? null : null,
      };
    }),
  });
}
