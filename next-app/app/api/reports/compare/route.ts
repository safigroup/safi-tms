import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { loadCompare } from "@/lib/reports/compare";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Every truck, route and customer side by side over an optional period
// (lib/reports/compare.ts). Read-only, visible to every role like the truck
// report (receivables already reach every role through /api/bootstrap).
export async function GET(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  const q = new URL(request.url).searchParams;
  const date = (key: string) => {
    const v = q.get(key);
    return v && DATE.test(v) ? v : null;
  };
  const from = date("from");
  const to = date("to");

  const result = await loadCompare(ctx, from, to);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json(result.report);
}
