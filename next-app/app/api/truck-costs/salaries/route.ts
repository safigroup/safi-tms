import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL } from "@/lib/auth/permissions";
import { rateToUsd, requestedCashAccount } from "@/lib/cashbook/server";
import { dayIn, today } from "@/lib/format";
import { allRows } from "@/lib/reports/rows";
import { monthBounds, monthName, previousMonth, suggestSalaries, type SalaryRow } from "@/lib/trucks/salaries";

// A month's driver salaries, as truck costs (lib/trucks/salaries.ts).
// GET ?month=YYYY-MM suggests a line per truck and driver from the month's
// trips and each driver's last salary, flagging what's already recorded.
// POST records the lines ticked, together: one that can't be saved stops
// the lot, and the answer says which line and why. Owner, admin and
// finance, like every truck cost.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LINES = 200;

export async function GET(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_EDIT_COMMERCIAL.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const todayIso = today(ctx.timeZone);
  const month = new URL(request.url).searchParams.get("month") ?? previousMonth(todayIso);
  const bounds = monthBounds(month);
  if (!bounds) {
    return NextResponse.json({ error: "Pick a month." }, { status: 400 });
  }

  const [trucks, trips, salaries] = await Promise.all([
    allRows<{ id: string; fleet_no: string; is_active: boolean }>((lo, hi) =>
      ctx.admin.from("trucks").select("id, fleet_no, is_active").eq("org_id", ctx.orgId).order("fleet_no").order("id").range(lo, hi),
    ),
    allRows<{ truck_id: string | null; driver_id: string | null; status: string; actual_load_date: string | null; actual_delivery_at: string | null }>((lo, hi) =>
      ctx.admin
        .from("trips")
        .select("truck_id, driver_id, status, actual_load_date, actual_delivery_at")
        .eq("org_id", ctx.orgId)
        .neq("status", "cancelled")
        .not("truck_id", "is", null)
        .not("driver_id", "is", null)
        .lte("actual_load_date", bounds.end)
        .order("id")
        .range(lo, hi),
    ),
    allRows<SalaryRow>((lo, hi) =>
      ctx.admin
        .from("truck_costs")
        .select("id, truck_id, driver_id, amount, currency, salary_month, incurred_on")
        .eq("org_id", ctx.orgId)
        .eq("category", "driver_salary")
        .order("id")
        .range(lo, hi),
    ),
  ]);
  const readError = trucks.error ?? trips.error ?? salaries.error;
  if (readError) {
    return NextResponse.json({ error: readError }, { status: 400 });
  }

  const delivered = dayIn(ctx.timeZone);
  const { lines, last } = suggestSalaries({
    month,
    todayIso,
    trucks: trucks.rows,
    trips: trips.rows.map((t) => ({ ...t, delivered_on: t.actual_delivery_at ? delivered(t.actual_delivery_at) : null })),
    salaries: salaries.rows,
  });
  // A truck out of service only when it drove or was paid for this month.
  const active = new Set(trucks.rows.filter((t) => t.is_active).map((t) => t.id));
  return NextResponse.json({
    month,
    lines: lines.filter((l) => active.has(l.truckId) || l.days > 0 || l.recorded.length),
    last: Object.fromEntries(last),
  });
}

type Line = { truckId?: unknown; driverId?: unknown; amount?: unknown; currency?: unknown; cashAccountId?: unknown };

export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_EDIT_COMMERCIAL.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const month = typeof body?.month === "string" ? body.month : "";
  const paidOn = typeof body?.paidOn === "string" && DATE.test(body.paidOn) ? body.paidOn : null;
  const lines: Line[] = Array.isArray(body?.lines) ? body.lines : [];
  if (!monthBounds(month)) return NextResponse.json({ error: "Pick the month these salaries are for." }, { status: 400 });
  if (!paidOn) return NextResponse.json({ error: "Enter the day they were paid." }, { status: 400 });
  if (!lines.length) return NextResponse.json({ error: "Nothing to record." }, { status: 400 });
  if (lines.length > MAX_LINES) return NextResponse.json({ error: `At most ${MAX_LINES} salaries at a time.` }, { status: 400 });

  const ids = (key: "truckId" | "driverId") => [...new Set(lines.map((l) => l[key]).filter((v): v is string => typeof v === "string" && !!v))];
  const [{ data: trucks }, { data: drivers }] = await Promise.all([
    ctx.admin.from("trucks").select("id, fleet_no").eq("org_id", ctx.orgId).in("id", ids("truckId")),
    ctx.admin.from("drivers").select("id, full_name").eq("org_id", ctx.orgId).in("id", ids("driverId")),
  ]);
  const truckById = new Map((trucks ?? []).map((t) => [t.id, t]));
  const driverById = new Map((drivers ?? []).map((d) => [d.id, d]));

  const rows = [];
  // Each line's truck, to name it in an answer about an account.
  const fleet: string[] = [];
  for (const [i, l] of lines.entries()) {
    const where = `Line ${i + 1}`;
    const truck = typeof l.truckId === "string" ? truckById.get(l.truckId) : undefined;
    const driver = typeof l.driverId === "string" ? driverById.get(l.driverId) : undefined;
    const currency = typeof l.currency === "string" && l.currency.trim() ? l.currency.trim().toUpperCase() : null;
    const amount = Number(l.amount);
    if (!truck) return NextResponse.json({ error: `${where}: pick a truck.`, line: i }, { status: 400 });
    if (!driver) return NextResponse.json({ error: `${where} (${truck.fleet_no}): pick the driver.`, line: i }, { status: 400 });
    if (!currency) return NextResponse.json({ error: `${where} (${truck.fleet_no}): pick a currency.`, line: i }, { status: 400 });
    if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: `${where} (${truck.fleet_no}): enter an amount greater than zero.`, line: i }, { status: 400 });
    rows.push({
      truck_id: truck.id,
      driver_id: driver.id,
      category: "driver_salary",
      salary_month: `${month}-01`,
      description: `${driver.full_name} — salary for ${monthName(month)}`,
      amount: Math.round(amount * 100) / 100,
      currency,
      incurred_on: paidOn,
      cash_account_id: requestedCashAccount(ctx.role, l.cashAccountId),
    });
    fleet.push(truck.fleet_no);
  }

  // The latest rate on file for each currency, as for a single cost.
  const rates = new Map<string, number>();
  for (const currency of new Set(rows.map((r) => r.currency))) {
    const rate = await rateToUsd(ctx.admin, ctx.orgId, currency);
    if (rate === null) return NextResponse.json({ error: `No exchange rate on file for ${currency}.` }, { status: 400 });
    rates.set(currency, rate);
  }

  // The accounts named, checked here so the answer can say which line: the
  // same rules the database applies (cash_link_guard), for a cost recorded
  // in the account's own currency.
  const accountIds = [...new Set(rows.map((r) => r.cash_account_id).filter((a): a is string => !!a))];
  if (accountIds.length) {
    const { data: accounts } = await ctx.admin
      .from("cash_accounts")
      .select("id, name, currency, opening_date, is_active")
      .eq("org_id", ctx.orgId)
      .in("id", accountIds);
    const byId = new Map((accounts ?? []).map((a) => [a.id, a]));
    for (const [i, r] of rows.entries()) {
      if (!r.cash_account_id) continue;
      const a = byId.get(r.cash_account_id);
      const problem = !a ? "that cashbook account wasn't found"
        : !a.is_active ? `${a.name} is closed`
        : a.currency !== r.currency ? `${a.name} is in ${a.currency}, and this salary is in ${r.currency}`
        : r.incurred_on < a.opening_date ? `${a.name} opens on ${a.opening_date}`
        : null;
      if (problem) return NextResponse.json({ error: `Line ${i + 1} (${fleet[i]}): ${problem}.`, line: i }, { status: 400 });
    }
  }

  const { data, error } = await ctx.admin
    .from("truck_costs")
    .insert(rows.map((r) => ({ ...r, org_id: ctx.orgId, fx_rate_to_usd: rates.get(r.currency)!, recorded_by: ctx.userId })))
    .select("id, amount_usd");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ added: data.length, amountUsd: data.reduce((s, r) => s + Number(r.amount_usd), 0) });
}
