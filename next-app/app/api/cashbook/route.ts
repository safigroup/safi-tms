import { NextResponse } from "next/server";
import { allRows } from "@/lib/reports/rows";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_USE_CASHBOOK } from "@/lib/auth/permissions";
import { TRANSFER_CATEGORY } from "@/lib/cashbook/categories";

// The Cashbook page's overview: every account with today's balance, the
// day of its latest entry and its latest balance check; the cash on hand
// across the open accounts in USD at the latest rates; the currencies an
// account can be opened in (USD plus any with a rate on file -- the same
// set the rest of the app offers); and categories this organization has
// already used, for the entry form's suggestions.
export async function GET() {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_USE_CASHBOOK.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const [accounts, balances, checks, fx, used] = await Promise.all([
    ctx.admin
      .from("cash_accounts")
      .select("id, name, kind, currency, opening_balance, opening_date, is_active")
      .eq("org_id", ctx.orgId)
      .order("name"),
    ctx.admin.from("cash_account_balances").select("account_id, balance, last_entry_on").eq("org_id", ctx.orgId),
    ctx.admin.from("cash_last_checks").select("account_id, checked_on, counted, difference").eq("org_id", ctx.orgId),
    // Every rate on file, newest first, however many there are: the first
    // of each currency is the one cash on hand converts at.
    allRows<{ currency: string; rate_to_usd: number; effective_on: string }>((lo, hi) =>
      ctx.admin.from("fx_rates").select("currency, rate_to_usd, effective_on").eq("org_id", ctx.orgId).order("effective_on", { ascending: false }).order("id").range(lo, hi),
    ),
    ctx.admin
      .from("cash_transactions")
      .select("direction, category")
      .eq("org_id", ctx.orgId)
      .neq("category", TRANSFER_CATEGORY)
      .order("created_at", { ascending: false })
      .limit(1000),
  ]);
  const failed = accounts.error?.message ?? balances.error?.message ?? checks.error?.message ?? fx.error ?? used.error?.message;
  if (failed) {
    return NextResponse.json({ error: failed }, { status: 400 });
  }

  const balanceById = new Map((balances.data ?? []).map((b) => [b.account_id, b]));
  const checkById = new Map((checks.data ?? []).map((c) => [c.account_id, c]));
  const latestRate = new Map<string, number>([["USD", 1]]);
  for (const r of fx.rows) if (!latestRate.has(r.currency)) latestRate.set(r.currency, Number(r.rate_to_usd));
  const currencies = Array.from(new Set(["USD", ...fx.rows.map((r) => r.currency)])).sort();

  const list = (accounts.data ?? []).map((a) => {
    const b = balanceById.get(a.id);
    const c = checkById.get(a.id);
    return {
      ...a,
      balance: b ? Number(b.balance) : Number(a.opening_balance),
      last_entry_on: b?.last_entry_on ?? null,
      last_check: c ? { checked_on: c.checked_on, counted: Number(c.counted), difference: Number(c.difference) } : null,
    };
  });

  // Cash on hand: every open account at its currency's latest rate. An
  // account in a currency with no rate on file is left out and named.
  let usd = 0;
  const missing = new Set<string>();
  for (const a of list) {
    if (!a.is_active) continue;
    const rate = latestRate.get(a.currency);
    if (rate === undefined) missing.add(a.currency);
    else usd += a.balance * rate;
  }
  const usedCategories = { in: new Set<string>(), out: new Set<string>() };
  for (const t of used.data ?? []) usedCategories[t.direction as "in" | "out"].add(t.category);

  return NextResponse.json({
    accounts: list,
    cashOnHand: { usd: Math.round(usd * 100) / 100, missing: [...missing].sort() },
    currencies,
    usedCategories: { in: [...usedCategories.in], out: [...usedCategories.out] },
  });
}
