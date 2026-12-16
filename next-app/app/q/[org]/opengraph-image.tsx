import { COPY } from "@/lib/quotes/copy";
import { loadQuotePage } from "@/lib/quotes/public";
import { CARD_SIZE, quoteCard } from "../card";

// The picture shown when a company's quote page link is shared.
export const alt = "Routes and prices";
export const size = CARD_SIZE;
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const page = await loadQuotePage(org);
  const t = COPY.en;
  if (!page) return quoteCard({ company: "Safi TMS", title: "Road freight quotes", price: null, time: null });
  const priced = page.routes.filter((r) => r.priceFromUsd !== null);
  const cheapest = priced.length ? Math.min(...priced.map((r) => r.priceFromUsd!)) : null;
  return quoteCard({
    company: page.company.name,
    title: `${page.routes.length} ${page.routes.length === 1 ? "route" : "routes"} with prices and transit times`,
    price: cheapest !== null ? `From ${t.usd(cheapest, "en")} per truck` : null,
    time: null,
    lines: page.routes.map((r) => `${r.from} → ${r.to}${r.priceFromUsd !== null ? ` · ${t.usd(r.priceFromUsd, "en")}` : ""}${r.stats ? ` · ${t.range(r.stats.daysLow, r.stats.daysHigh, "en")}` : ""}`),
  });
}
