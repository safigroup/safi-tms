import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { loadTruckReport } from "@/lib/reports/truckReport";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Revenue/expense report for one truck over an optional date range
// (lib/reports/truckReport.ts). Read-only -- no role gate beyond normal
// auth, matching the rest of the app's precedent that financial figures
// are visible to every role.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }

  const { id } = await params;
  const { searchParams } = new URL(request.url);
  const date = (key: string) => {
    const v = searchParams.get(key);
    return v && DATE.test(v) ? v : null;
  };
  const from = date("from");
  const to = date("to");
  const prevFrom = date("prevFrom");
  const prevTo = date("prevTo");
  const includeLedgers = searchParams.get("includeLedgers") === "1";

  const result = await loadTruckReport(ctx, id, { from, to, prevFrom, prevTo, includeLedgers });
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result.report);
}
