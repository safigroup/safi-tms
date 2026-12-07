// Recalling the costs of an earlier trip on the same road (Cost docket ->
// "From past trips"): which trips count as the same road, where each
// recalled cost lands on the new trip's calendar, what a cost usually is on
// that road, and which recalled costs this trip already has. Pure
// functions, shared by GET /api/trips/[id]/recall and the docket.

const DAY_MS = 86_400_000;
const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const utc = (d: string) => Date.parse(d.slice(0, 10) + "T00:00:00Z");
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

// The same road: the same route and the same border crossing (the trip's
// own borders, else its route's -- trip_board.borders), in the same order.
export function sameCrossing(a: string[] | null | undefined, b: string[] | null | undefined) {
  const x = (a ?? []).map(norm).filter(Boolean);
  const y = (b ?? []).map(norm).filter(Boolean);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// A recalled cost's date on the new trip: as many days after its loading
// as it was after the earlier trip's loading (border fees on day 4 then,
// day 4 now). Never after today; today when the new trip hasn't loaded.
export function shiftedDate(costDate: string, sourceLoad: string | null, targetLoad: string | null, todayIso: string): { date: string; capped: boolean } {
  if (!sourceLoad || !targetLoad) return { date: todayIso, capped: false };
  const shifted = iso(utc(targetLoad) + (utc(costDate) - utc(sourceLoad)));
  return shifted > todayIso ? { date: todayIso, capped: true } : { date: shifted, capped: false };
}

// What makes two costs "the same cost" on a road: the kind, where it was
// paid and the currency it was paid in.
export const costKey = (c: { category: string; location: string | null; currency: string }) => `${c.category}|${norm(c.location)}|${c.currency}`;

export type Usual = { median: number; trips: number; low: number; high: number };

// What each cost usually comes to on the road, from earlier trips' costs:
// the middle amount (in the currency paid), the range, and on how many
// trips it was paid. Only for costs paid on at least two trips.
export function usualCosts(costs: { trip_id: string; category: string; location: string | null; currency: string; amount: number }[]): Record<string, Usual> {
  const byKey = new Map<string, { amounts: number[]; trips: Set<string> }>();
  for (const c of costs) {
    const k = costKey(c);
    const g = byKey.get(k) ?? { amounts: [], trips: new Set<string>() };
    g.amounts.push(Number(c.amount));
    g.trips.add(c.trip_id);
    byKey.set(k, g);
  }
  const out: Record<string, Usual> = {};
  for (const [k, g] of byKey) {
    if (g.trips.size < 2) continue;
    const a = [...g.amounts].sort((x, y) => x - y);
    const mid = Math.floor(a.length / 2);
    out[k] = { median: a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2, trips: g.trips.size, low: a[0], high: a.at(-1)! };
  }
  return out;
}

// The cost this trip already has that a recalled one would repeat: the
// same kind at the same place (or, with no place on either, the same
// description). Each existing cost answers for one recalled cost only.
export function alreadyRecorded<T extends { id: string; category: string; location: string | null; description: string | null; incurred_on: string }>(
  recalled: { category: string; location: string | null; description: string | null }[],
  existing: T[],
): (T | null)[] {
  const used = new Set<string>();
  return recalled.map((r) => {
    const hit = existing.find((e) =>
      !used.has(e.id)
      && e.category === r.category
      && (norm(r.location) || norm(e.location) ? norm(e.location) === norm(r.location) : norm(e.description) === norm(r.description)),
    );
    if (hit) used.add(hit.id);
    return hit ?? null;
  });
}

export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY_MS);
