import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { loadCompare } from "@/lib/reports/compare";
import { loadTruckReport } from "@/lib/reports/truckReport";
import { buildReportsWorkbook } from "@/lib/reports/workbook";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// The Reports page's period as an .xlsx file (lib/reports/workbook.ts):
// Trucks, Routes, Customers, Trips and Truck costs. ?truck= narrows it to
// one truck and adds a Summary sheet, its report page as numbers; ?lang=fr
// for French. Visible to every role, like the reports.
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
  if (from && to && from > to) {
    return NextResponse.json({ error: "The end date is before the start date." }, { status: 400 });
  }
  const lang = q.get("lang") === "fr" ? "fr" : "en";

  let truck: { id: string; fleet_no: string } | null = null;
  const truckId = q.get("truck");
  if (truckId) {
    const { data } = await ctx.admin.from("trucks").select("id, fleet_no").eq("id", truckId).eq("org_id", ctx.orgId).maybeSingle();
    if (!data) return NextResponse.json({ error: "truck not found" }, { status: 404 });
    truck = data;
  }

  const result = await loadCompare(ctx, from, to, truck?.id ?? null);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  // One truck's workbook opens with its report page as numbers.
  let truckReport = null;
  if (truck) {
    const own = await loadTruckReport(ctx, truck.id, { from, to, prevFrom: null, prevTo: null, includeLedgers: false });
    if ("error" in own) return NextResponse.json({ error: own.error }, { status: own.status });
    truckReport = own.report;
  }
  try {
    const file = await buildReportsWorkbook({ ...result, lang, company: ctx.orgName, timeZone: ctx.timeZone, truck: truck?.fleet_no ?? null, truckReport });
    const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-");
    const name = `${truck ? safe(truck.fleet_no) : "reports"}-${from ?? "start"}-to-${to ?? result.report.today}.xlsx`;
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
