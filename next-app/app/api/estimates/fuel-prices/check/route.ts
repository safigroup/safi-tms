import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_EDIT_COMMERCIAL } from "@/lib/auth/permissions";
import { refreshEstimates } from "@/lib/estimates/store";
import { checkOfficialPrices } from "@/lib/fuel/official";
import { today } from "@/lib/format";

// "Check now" in the Estimator's fuel prices: looks for a new EWURA or ERB
// notice straight away instead of waiting for the morning's check, then
// works the company's estimates out again. A regulator checked in the last
// few minutes isn't checked again. Owners, admins and finance.
export const maxDuration = 300;

export async function POST() {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_EDIT_COMMERCIAL.has(ctx.role)) {
    return NextResponse.json({ error: "Only an owner, admin or finance can check for new fuel prices." }, { status: 403 });
  }
  const day = today(ctx.timeZone);
  const results = await checkOfficialPrices(ctx.admin, day, { unlessRecent: true });
  const refreshed = results.some((r) => r.outcome === "new") ? await refreshEstimates(ctx.admin, ctx.orgId, day) : null;
  return NextResponse.json({ ok: true, results, refreshed: refreshed ? !refreshed.error : null });
}
