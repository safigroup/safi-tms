import { loadTracking } from "@/lib/tracking/public";
import { CARD_SIZE, quoteCard } from "../../q/card";

// The picture shown when a tracking link is shared (WhatsApp and the like):
// the company, the customer's reference or trip, where it is and the
// expected delivery, on the quote pages' navy card. English: the page's
// title and description carry the visitor's language.
export const alt = "Shipment tracking";
export const size = CARD_SIZE;
export const contentType = "image/png";

const STAGE = { booked: "Booked", loading: "Loading", road: "On the road", border: "At a border", delivered: "Delivered" } as const;

export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const page = await loadTracking(token);
  if (!page || page.ended) {
    return quoteCard({ company: page?.company?.name ?? "Safi TMS", title: "Shipment tracking", price: null, time: null, status: "This link has ended", foot: "Shipment tracking · EN / FR" });
  }
  const eta = page.plannedEta
    ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${page.plannedEta}T00:00:00Z`))
    : null;
  return quoteCard({
    company: `${page.company.name}${page.ref ? ` · ${page.ref}` : ""}`,
    title: `${page.origin} → ${page.destination}`,
    price: null,
    time: null,
    status: page.stage === "delivered" ? "Delivered" : `${STAGE[page.stage]}${page.late ? " · running late" : eta ? ` · expected around ${eta}` : ""}`,
    stops: [
      { name: page.origin, border: false },
      ...page.crossings.map((c) => ({ name: c.name, border: true })),
      { name: page.destination, border: false },
    ],
    foot: "Shipment tracking · EN / FR",
  });
}
