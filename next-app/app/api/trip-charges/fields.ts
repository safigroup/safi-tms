import { CHARGE_KINDS } from "@/lib/billing/charges";
import type { ChargeKind } from "@/lib/types";

// An extra charge's fields from a request body, checked. Shared by
// POST /api/trip-charges and PATCH /api/trip-charges/[id].
export function chargeFields(body: Record<string, unknown>):
  | { values: { kind: ChargeKind; description: string | null; quantity: number; unit_price: number; currency: string; incurred_on: string | null; place: string | null; cost_id: string | null } }
  | { error: string } {
  const kind = String(body.kind ?? "") as ChargeKind;
  if (!CHARGE_KINDS.includes(kind)) return { error: "Pick what the charge is for." };
  const quantity = Number(body.quantity ?? 1);
  if (!Number.isFinite(quantity) || quantity <= 0) return { error: "The quantity must be more than zero." };
  const unitPrice = Number(body.unitPrice);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) return { error: "Enter the rate, more than zero." };
  const currency = String(body.currency ?? "USD").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { error: "Pick the currency." };
  const incurredOn = body.incurredOn ? String(body.incurredOn) : null;
  if (incurredOn && !/^\d{4}-\d{2}-\d{2}$/.test(incurredOn)) return { error: "Pick a valid date." };
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const costId = typeof body.costId === "string" && /^[0-9a-f-]{36}$/i.test(body.costId) ? body.costId : null;
  return {
    values: {
      kind,
      description: text(body.description, 300),
      quantity: Math.round(quantity * 1000) / 1000,
      unit_price: Math.round(unitPrice * 100) / 100,
      currency,
      incurred_on: incurredOn,
      place: text(body.place, 120),
      cost_id: costId,
    },
  };
}
