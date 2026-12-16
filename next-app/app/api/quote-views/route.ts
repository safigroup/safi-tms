import { NextResponse } from "next/server";
import { countQuoteView } from "@/lib/quotes/views";
import { createClient } from "@/lib/supabase/server";

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Public: one visit to a quote page (app/q/ViewCounter.tsx sends it once a
// page a day from a browser). Signed-in people -- the company's own team
// checking its page -- aren't counted. Always answers 204: a counter has
// nothing to tell the page.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const page = typeof body?.page === "string" && SLUG.test(body.page) ? body.page : null;
  const route = typeof body?.route === "string" && SLUG.test(body.route) ? body.route : null;
  if (page) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) await countQuoteView(page, route);
  }
  return new NextResponse(null, { status: 204 });
}
