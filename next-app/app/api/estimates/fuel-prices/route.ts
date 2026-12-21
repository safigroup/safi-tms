import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL } from "@/lib/auth/permissions";
import { today } from "@/lib/format";
import { refreshEstimates } from "@/lib/estimates/store";

// A diesel price the company enters for a country (and town): an official
// cap from EWURA or ERB, or a figure of its own. The route estimates use
// the latest one dated on or before today, so they're worked out again as
// soon as it's saved. Owners, admins and finance, as for exchange rates.
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_EDIT_COMMERCIAL.has(ctx.role)) {
    return NextResponse.json({ error: "Only an owner, admin or finance can enter fuel prices." }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const country = typeof body?.country === "string" ? body.country.trim().toUpperCase() : "";
  const currency = typeof body?.currency === "string" ? body.currency.trim().toUpperCase() : "";
  const price = Number(body?.price);
  const effectiveOn = typeof body?.effectiveOn === "string" && DATE.test(body.effectiveOn) ? body.effectiveOn : null;
  const place = typeof body?.place === "string" && body.place.trim() ? body.place.trim().slice(0, 80) : null;
  const note = typeof body?.note === "string" && body.note.trim() ? body.note.trim().slice(0, 200) : null;
  if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "Pick a country." }, { status: 400 });
  if (!/^[A-Z]{3}$/.test(currency)) return NextResponse.json({ error: "Pick a currency." }, { status: 400 });
  if (!(price > 0) || price > 1_000_000) return NextResponse.json({ error: "Enter the price of a litre." }, { status: 400 });
  if (!effectiveOn) return NextResponse.json({ error: "Enter the date it applies from." }, { status: 400 });
  const day = today(ctx.timeZone);
  if (effectiveOn > day) return NextResponse.json({ error: "The date is after today: enter it when it applies." }, { status: 400 });

  // a price in a currency with no exchange rate couldn't be used
  if (currency !== "USD") {
    const { data: rate } = await ctx.admin.from("fx_rates").select("id").eq("org_id", ctx.orgId).eq("currency", currency).limit(1).maybeSingle();
    if (!rate) return NextResponse.json({ error: `There's no exchange rate for ${currency}. Add one under Admin → Exchange rates first.` }, { status: 400 });
  }

  const { error } = await ctx.admin.from("fuel_prices").insert({
    org_id: ctx.orgId,
    country,
    place,
    price,
    currency,
    effective_on: effectiveOn,
    source: "manual",
    note,
    created_by: ctx.userId,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  const refreshed = await refreshEstimates(ctx.admin, ctx.orgId, day);
  return NextResponse.json({ ok: true, refreshed: !refreshed.error });
}
