import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_TRIPS } from "@/lib/auth/permissions";

// Closes several invoiced trips at once (the Board's Ready to close). Body:
// { tripIds }. close_trips() does them in one transaction: a trip that
// isn't invoiced (or isn't this company's) stops them all, and names it.
export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_TRIPS.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const ids: unknown = body?.tripIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x))) {
    return NextResponse.json({ error: "Choose the trips to close." }, { status: 400 });
  }
  const { data, error } = await ctx.admin.rpc("close_trips", { p_org: ctx.orgId, p_trips: ids, p_user: ctx.userId });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true, closed: data });
}
