import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_USE_CASHBOOK } from "@/lib/auth/permissions";

// Undo a balance check: the check goes, and so does the entry it recorded
// for its difference, if it recorded one. Other entries are untouched.
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_USE_CASHBOOK.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const { id } = await params;
  const { data: gone, error } = await ctx.admin
    .from("cash_balance_checks")
    .delete()
    .eq("id", id)
    .eq("org_id", ctx.orgId)
    .select("adjustment_id");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (!gone?.length) {
    return NextResponse.json({ error: "check not found" }, { status: 404 });
  }
  const adjustment = gone[0].adjustment_id;
  if (adjustment) {
    const { error: adjError } = await ctx.admin.from("cash_transactions").delete().eq("id", adjustment).eq("org_id", ctx.orgId);
    if (adjError) {
      return NextResponse.json({ error: `The check was removed, but not the entry it recorded: ${adjError.message}` }, { status: 400 });
    }
  }
  return NextResponse.json({ ok: true });
}
