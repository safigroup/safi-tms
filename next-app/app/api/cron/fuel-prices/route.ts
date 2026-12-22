import { NextResponse } from "next/server";
import { getAuthedCron } from "@/lib/auth/getAuthedCron";
import { checkOfficialPrices } from "@/lib/fuel/official";
import { today } from "@/lib/format";

// Runs daily (see vercel.json), an hour before the route estimates are
// worked out, and looks for a new official diesel price notice from EWURA
// (Tanzania) and ERB (Zambia), saving the prices if they pass the checks
// (lib/fuel/official.ts). The estimates job then uses them for everyone.
// Running twice does no harm: a notice already saved is left alone.
export const maxDuration = 300;

export async function GET(request: Request) {
  const ctx = await getAuthedCron(request);
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  const results = await checkOfficialPrices(ctx.admin, today("Africa/Dar_es_Salaam"));
  const failed = results.filter((r) => r.outcome === "failed");
  return NextResponse.json({ ok: failed.length === 0, results }, { status: failed.length ? 500 : 200 });
}
