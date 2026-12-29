import { NextResponse } from "next/server";
import { countTrackingView, TOKEN } from "@/lib/tracking/public";
import { createClient } from "@/lib/supabase/server";

// Public: one visit to a tracking page (app/t/ViewCounter.tsx sends it once
// a day from a browser). Signed-in people -- the company's own team
// checking the link -- aren't counted. Always answers 204.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const token = typeof body?.token === "string" && TOKEN.test(body.token) ? body.token : null;
  if (token) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) await countTrackingView(token);
  }
  return new NextResponse(null, { status: 204 });
}
