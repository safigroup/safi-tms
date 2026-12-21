import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_TRIPS } from "@/lib/auth/permissions";
import { requestedCashAccount } from "@/lib/cashbook/server";

// Several costs on one trip at once -- the Cost docket's Add costs:
// "Several at once" (typed from the driver's sheet) and "Copy from a past
// trip" (an earlier trip's costs on the same road, recalled and edited).
// Each line follows POST /api/trip-costs exactly (litres x price worked out
// here, the latest rate on file frozen on the cost, the cashbook account
// only from someone who can use the cashbook). A fuel line may also give
// its litres alone, with the amount as paid: the price a litre is then
// worked out from them, for the record. Every line is checked first and
// they go in together: one that can't be saved stops the lot, and the
// answer says which line and why.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAYERS = new Set(["driver_float", "office", "agent", "card"]);
const IN_CASHBOOK = new Set(["office", "agent", "card"]);
const MAX_LINES = 100;

type Line = {
  category?: unknown;
  amount?: unknown;
  currency?: unknown;
  incurredOn?: unknown;
  location?: unknown;
  description?: unknown;
  paidBy?: unknown;
  liters?: unknown;
  pricePerLiter?: unknown;
  emptyReturn?: unknown;
  cashAccountId?: unknown;
};

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_TRIPS.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const tripId = typeof body?.tripId === "string" ? body.tripId : null;
  const lines: Line[] = Array.isArray(body?.lines) ? body.lines : [];
  if (!tripId) return NextResponse.json({ error: "Pick a trip first." }, { status: 400 });
  if (!lines.length) return NextResponse.json({ error: "Nothing to add." }, { status: 400 });
  if (lines.length > MAX_LINES) return NextResponse.json({ error: `At most ${MAX_LINES} costs at a time.` }, { status: 400 });

  const { data: trip } = await ctx.admin.from("trips").select("id").eq("id", tripId).eq("org_id", ctx.orgId).maybeSingle();
  if (!trip) return NextResponse.json({ error: "trip not found" }, { status: 404 });

  // Each line as POST /api/trip-costs reads one.
  const rows = [];
  for (const [i, l] of lines.entries()) {
    const where = `Line ${i + 1}`;
    const category = text(l.category);
    const currency = text(l.currency)?.toUpperCase() ?? null;
    const incurredOn = typeof l.incurredOn === "string" && DATE.test(l.incurredOn) ? l.incurredOn : null;
    const paidBy = typeof l.paidBy === "string" && PAYERS.has(l.paidBy) ? l.paidBy : null;
    const liters = Number(l.liters);
    const pricePerLiter = Number(l.pricePerLiter);
    const hasFuelBreakdown = Number.isFinite(liters) && liters > 0 && Number.isFinite(pricePerLiter) && pricePerLiter > 0;
    const litersAlone = !hasFuelBreakdown && Number.isFinite(liters) && liters > 0;
    const amount = hasFuelBreakdown ? Math.round(liters * pricePerLiter * 100) / 100 : Number(l.amount);
    if (!category) return NextResponse.json({ error: `${where}: pick a category.`, line: i }, { status: 400 });
    if (!currency) return NextResponse.json({ error: `${where}: pick a currency.`, line: i }, { status: 400 });
    if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: `${where}: enter an amount greater than zero.`, line: i }, { status: 400 });
    if (!incurredOn) return NextResponse.json({ error: `${where}: enter the date it was paid.`, line: i }, { status: 400 });
    if (!paidBy) return NextResponse.json({ error: `${where}: say who paid it.`, line: i }, { status: 400 });
    rows.push({
      category,
      currency,
      amount,
      incurred_on: incurredOn,
      location: text(l.location),
      description: text(l.description),
      paid_by: paidBy,
      liters: hasFuelBreakdown || litersAlone ? liters : null,
      price_per_liter: hasFuelBreakdown ? pricePerLiter : litersAlone ? Math.round((amount / liters) * 10000) / 10000 : null,
      is_empty_return: l.emptyReturn === true,
      cash_account_id: IN_CASHBOOK.has(paidBy) ? requestedCashAccount(ctx.role, l.cashAccountId) : null,
    });
  }

  // The latest rate on file for each currency, as for a single cost.
  const rates = new Map<string, number>([["USD", 1]]);
  for (const currency of new Set(rows.map((r) => r.currency))) {
    if (rates.has(currency)) continue;
    const { data: rate } = await ctx.admin
      .from("fx_rates")
      .select("rate_to_usd")
      .eq("org_id", ctx.orgId)
      .eq("currency", currency)
      .order("effective_on", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!rate) return NextResponse.json({ error: `No exchange rate on file for ${currency}.` }, { status: 400 });
    rates.set(currency, Number(rate.rate_to_usd));
  }

  // The accounts named, checked here so the answer can say which line:
  // the same rules the database applies (cash_link_guard), for a cost
  // recorded in the account's own currency.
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
        : a.currency !== r.currency ? `${a.name} is in ${a.currency}, and this cost is in ${r.currency}`
        : r.incurred_on < a.opening_date ? `${a.name} opens on ${a.opening_date}`
        : null;
      if (problem) return NextResponse.json({ error: `Line ${i + 1}: ${problem}.`, line: i }, { status: 400 });
    }
  }

  const { data, error } = await ctx.admin
    .from("trip_costs")
    .insert(rows.map((r) => ({ ...r, org_id: ctx.orgId, trip_id: tripId, fx_rate_to_usd: rates.get(r.currency)!, recorded_by: ctx.userId })))
    .select("id, amount_usd");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ added: data.length, amountUsd: data.reduce((s, r) => s + Number(r.amount_usd), 0) });
}
