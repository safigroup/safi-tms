import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { loadCompare } from "@/lib/reports/compare";
import { allRows, chunks } from "@/lib/reports/rows";
import { loadTruckReport } from "@/lib/reports/truckReport";
import { buildReportsWorkbook, type LedgerEvent } from "@/lib/reports/workbook";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// The Reports page's period as an .xlsx file (lib/reports/workbook.ts):
// Trucks, Routes, Customers, Trips and Truck costs. ?truck= narrows it to
// one truck and adds a Summary sheet, its report page as numbers, and a
// Trip ledgers sheet, every trip's costs and funds as on its printed
// ledger; ?lang=fr for French. Visible to every role, like the reports.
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
  // One truck's workbook opens with its report page as numbers, and ends
  // with each trip's ledger -- its trip history too, to put each cost on
  // its stretch of the route as the Cost docket does.
  let truckReport = null;
  let ledgerEvents: LedgerEvent[] = [];
  if (truck) {
    const own = await loadTruckReport(ctx, truck.id, { from, to, prevFrom: null, prevTo: null, includeLedgers: true });
    if ("error" in own) return NextResponse.json({ error: own.error }, { status: own.status });
    truckReport = own.report;
    const batches = await Promise.all(chunks(own.report.trips.map((t) => t.trip_id)).map((chunk) =>
      allRows<LedgerEvent>((lo, hi) =>
        ctx.admin
          .from("trip_events")
          .select("id, trip_id, event_type, location, occurred_at, from_status, to_status")
          .eq("org_id", ctx.orgId)
          .in("trip_id", chunk)
          .order("occurred_at")
          .order("id")
          .range(lo, hi),
      ),
    ));
    const failed = batches.find((b) => b.error);
    if (failed) return NextResponse.json({ error: failed.error }, { status: 400 });
    ledgerEvents = batches.flatMap((b) => b.rows);
  }
  try {
    const file = await buildReportsWorkbook({ ...result, lang, company: ctx.orgName, timeZone: ctx.timeZone, truck: truck?.fleet_no ?? null, truckReport, ledgerEvents });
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
