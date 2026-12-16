import "server-only";
import { dayIn } from "@/lib/format";
import { createAdminClientInternal } from "@/lib/supabase/admin";

// Counts a visit to a live quote page (POST /api/quote-views), on the
// company's calendar: the company page itself, or one of its shown routes.
// Like the other public writes the service-role client stays in this file;
// anything that doesn't match a live page is ignored, and so is a failure.
export async function countQuoteView(page: string, route: string | null): Promise<void> {
  const admin = createAdminClientInternal();
  const { data: org } = await admin.from("organizations").select("id, time_zone, quote_live").eq("quote_slug", page).maybeSingle();
  if (!org?.quote_live) return;
  let routeId: string | null = null;
  if (route) {
    const { data: pub } = await admin.from("published_routes").select("route_id, shown").eq("org_id", org.id).eq("slug", route).maybeSingle();
    if (!pub?.shown) return;
    routeId = pub.route_id;
  }
  const { error } = await admin.rpc("count_quote_view", { p_org: org.id, p_route: routeId, p_day: dayIn(org.time_zone || "UTC")(Date.now()) });
  if (error) console.error("[countQuoteView]", error.message);
}
