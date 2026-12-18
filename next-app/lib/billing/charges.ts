import type { ChargeKind, TripCharge } from "@/lib/types";

// Extra charges on a trip (trip_charges): what each kind is called, and the
// text of its invoice line -- the same words the database writes
// (public.charge_line_text), for the Raise pop-up's preview.

export const CHARGE_KINDS: ChargeKind[] = ["detention", "demurrage", "storage", "border_fees", "escort", "rerouting", "other"];

export const CHARGE_LABEL: Record<ChargeKind, string> = {
  detention: "Detention",
  demurrage: "Demurrage",
  storage: "Storage",
  border_fees: "Border fees",
  escort: "Escort",
  rerouting: "Re-routing",
  other: "Extra charge",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function chargeLineText(c: Pick<TripCharge, "kind" | "description" | "place" | "incurred_on">, tripNo: string) {
  const d = c.incurred_on ? c.incurred_on.split("-").map(Number) : null;
  return (
    `${tripNo} — ${CHARGE_LABEL[c.kind] ?? "Extra charge"}` +
    (c.description?.trim() ? `: ${c.description.trim()}` : "") +
    (c.place?.trim() ? `, ${c.place.trim()}` : "") +
    (d ? ` (${d[2]} ${MONTHS[d[1] - 1]} ${d[0]})` : "")
  );
}

// A trip cost's category, as the kind of extra charge that passes it on.
export function kindForCost(category: string): ChargeKind {
  if (category === "detention" || category === "demurrage" || category === "border_fees" || category === "escort") return category;
  return "other";
}
