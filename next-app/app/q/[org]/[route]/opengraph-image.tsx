import { COPY } from "@/lib/quotes/copy";
import { loadQuotePage } from "@/lib/quotes/public";
import { CARD_SIZE, quoteCard } from "../../card";

// The picture shown when a route's quote page link is shared: the route,
// its "from" price, the usual time and the borders on the way.
export const alt = "Route, price and transit time";
export const size = CARD_SIZE;
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ org: string; route: string }> }) {
  const { org, route: slug } = await params;
  const page = await loadQuotePage(org);
  const route = page?.routes.find((r) => r.slug === slug);
  const t = COPY.en;
  if (!page || !route) return quoteCard({ company: "Safi TMS", title: "Road freight quotes", price: null, time: null });
  return quoteCard({
    company: page.company.name,
    title: `${route.from} → ${route.to}`,
    price: route.priceFromUsd !== null ? `From ${t.usd(route.priceFromUsd, "en")} per truck` : null,
    time: route.stats ? t.usually(t.range(route.stats.daysLow, route.stats.daysHigh, "en")) : null,
    stops: [
      { name: route.from, border: false },
      ...route.borders.map((b) => ({ name: b.split("/")[0].trim(), border: true })),
      { name: route.to, border: false },
    ],
  });
}
