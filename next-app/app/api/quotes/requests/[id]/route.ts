import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_SEE_QUOTE_REQUESTS } from "@/lib/auth/permissions";

const STATUSES = new Set(["new", "quoted", "won", "lost"]);

// A quote request's progress: new -> quoted -> won or lost (or back).
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_SEE_QUOTE_REQUESTS.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const status = typeof body?.status === "string" && STATUSES.has(body.status) ? body.status : null;
  if (!status) {
    return NextResponse.json({ error: "Pick new, quoted, won or lost." }, { status: 400 });
  }
  const { data, error } = await ctx.admin
    .from("quote_requests")
    .update({ status, status_changed_at: new Date().toISOString(), status_changed_by: ctx.userId })
    .eq("id", id)
    .eq("org_id", ctx.orgId)
    .select("id")
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (!data) {
    return NextResponse.json({ error: "request not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
