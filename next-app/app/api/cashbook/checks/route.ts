import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_USE_CASHBOOK } from "@/lib/auth/permissions";
import { getOrgCashAccount, rateToUsd } from "@/lib/cashbook/server";

// Save a balance check: what the bank app, wallet or cash count said on a
// day. With a category, any difference from the cashbook's balance for that
// day is recorded as an entry dated that day, in the same step
// (record_balance_check, which also refuses a closed account, a day before
// the account opened or in the future). Without one, the check is kept with
// its difference showing until the missing entries are found.
export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_USE_CASHBOOK.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  if (typeof body.checkedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.checkedOn)) {
    return NextResponse.json({ error: "Enter the day you checked." }, { status: 400 });
  }
  const counted = Number(body.counted);
  if (body.counted === "" || body.counted === null || !Number.isFinite(counted) || Math.abs(counted) >= 1e12) {
    return NextResponse.json({ error: "Enter the balance you counted." }, { status: 400 });
  }
  const category = typeof body.category === "string" ? body.category.trim() : "";
  const note = typeof body.note === "string" ? body.note.trim() : "";

  const account = await getOrgCashAccount(ctx.admin, ctx.orgId, body.accountId);
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });
  const rate = category ? await rateToUsd(ctx.admin, ctx.orgId, account.currency) : null;

  const { data, error } = await ctx.admin.rpc("record_balance_check", {
    p_org: ctx.orgId,
    p_account: account.id,
    p_on: body.checkedOn,
    p_counted: counted,
    p_category: category || null,
    p_rate: rate,
    p_note: note || null,
    p_user: ctx.userId,
  });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json(data);
}
