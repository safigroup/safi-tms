import { NextResponse } from "next/server";
import { getAuthedCron } from "@/lib/auth/getAuthedCron";
import { today } from "@/lib/format";
import { refreshEstimates } from "@/lib/estimates/store";

// Runs daily (see vercel.json), half an hour after the exchange rates are
// refreshed, and works out every company's route estimates again from its
// trips, today's rates and the latest fuel prices (lib/estimates/store.ts).
// Each company's estimate is dated in its own time zone; running twice on
// a day replaces that day's figures, so a duplicated delivery does no harm.
export async function GET(request: Request) {
  const ctx = await getAuthedCron(request);
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }

  const { data: orgs, error } = await ctx.admin.from("organizations").select("id, time_zone");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const done: { org: string; routes: number }[] = [];
  const failed: { org: string; error: string }[] = [];
  for (const org of orgs ?? []) {
    const { estimates, error: refreshError } = await refreshEstimates(ctx.admin, org.id, today(org.time_zone || "Africa/Dar_es_Salaam"));
    if (refreshError) failed.push({ org: org.id, error: refreshError });
    else done.push({ org: org.id, routes: estimates.length });
  }
  return NextResponse.json({ ok: failed.length === 0, done, failed }, { status: failed.length ? 500 : 200 });
}
