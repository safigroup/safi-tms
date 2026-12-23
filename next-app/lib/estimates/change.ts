import type { EstimateLine, FuelZone, SavedEstimate } from "@/lib/estimates/model";

// Why a route's estimate moved between two days: line by line, biggest
// first, and for fuel how much came from the litres and how much from the
// price -- the diesel price itself, or the exchange rate it's valued at.
// Pure, so the Estimator works it out in the browser from the two saved
// estimates (route_estimates).

export type ChangeItem = {
  key: string;
  label: string;
  usd: number;
  why: string[];
};

export type EstimateChange = {
  fromDay: string;
  toDay: string;
  beforeUsd: number;
  nowUsd: number;
  usd: number;
  items: ChangeItem[];
  // what else moved: trips the figures rest on
  context: string[];
  // compared on the full cost (else trip costs)
  fullCost: boolean;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const MIN_USD = 0.5;
const CURRENCY_NAME: Record<string, string> = { TZS: "the shilling", ZMW: "the kwacha", KES: "the Kenyan shilling", UGX: "the Ugandan shilling", RWF: "the Rwandan franc", CDF: "the Congolese franc", MWK: "the kwacha (Malawi)", BIF: "the Burundian franc" };
const COUNTRY_OF: Record<string, string> = { TZS: "Tanzania", ZMW: "Zambia", RWF: "Rwanda", UGX: "Uganda", KES: "Kenya", BIF: "Burundi", MWK: "Malawi", CDF: "DR Congo", USD: "USD" };
const fmt = (n: number, d = 2) => n.toLocaleString("en-US", { maximumFractionDigits: d });
const pctText = (a: number, b: number) => `${Math.abs((a / b - 1) * 100).toFixed(1)}%`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayText = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const usdText = (n: number) => `${n >= 0 ? "+" : "−"}USD ${fmt(Math.abs(n))}`;

// A litre's price in dollars across where fuel is bought.
const blended = (zones: FuelZone[]) => zones.reduce((s, z) => s + z.share * (z.priceUsd ?? 0), 0);

function fuelWhy(before: SavedEstimate, now: SavedEstimate): string[] {
  const a = before.fuel;
  const b = now.fuel;
  if (a.method !== "litres" || b.method !== "litres" || !a.litres || !b.litres) return [];
  const why: string[] = [];
  const p0 = blended(a.zones);
  const p1 = blended(b.zones);
  const litresEffect = (b.litres - a.litres) * p0;
  const priceEffect = b.litres * (p1 - p0);
  if (Math.abs(litresEffect) >= MIN_USD) {
    why.push(`${usdText(litresEffect)} from the litres: ${fmt(a.litres, 0)} → ${fmt(b.litres, 0)} L${b.litresFromTrips !== a.litresFromTrips ? `, now from ${b.litresFromTrips} trips` : ""}`);
  }
  if (Math.abs(priceEffect) >= MIN_USD) {
    const parts: string[] = [];
    for (const z1 of b.zones) {
      const z0 = a.zones.find((z) => z.currency === z1.currency);
      if (!z0 || z0.price === null || z1.price === null || z0.priceUsd === null || z1.priceUsd === null) continue;
      const where = COUNTRY_OF[z1.currency] ?? z1.currency;
      if (Math.abs(z1.price - z0.price) >= 0.005 * z0.price) {
        const src = z1.priceFrom === "official" ? ` (${z1.priceSource === "ewura" ? "EWURA cap" : z1.priceSource === "erb" ? "ERB price" : "official"})` : z1.priceFrom === "entered" ? " (entered)" : "";
        parts.push(`diesel in ${where} ${fmt(z0.price)} → ${fmt(z1.price)} ${z1.priceCurrency ?? ""}${src}`.replace(/\s+\(/, " ("));
      }
      if (z1.currency !== "USD" && z0.price > 0 && z1.price > 0) {
        const r0 = z0.priceUsd / z0.price;
        const r1 = z1.priceUsd / z1.price;
        if (Math.abs(r1 / r0 - 1) >= 0.003) parts.push(`${CURRENCY_NAME[z1.currency] ?? z1.currency} ${pctText(r1, r0)} ${r1 > r0 ? "stronger" : "weaker"}`);
      }
      if (Math.abs(z1.share - z0.share) >= 0.05) parts.push(`${Math.round(z0.share * 100)}% → ${Math.round(z1.share * 100)}% bought in ${where}`);
    }
    why.push(`${usdText(priceEffect)} from the price${parts.length ? `: ${parts.join("; ")}` : ""}`);
  }
  return why;
}

function lineWhy(a: EstimateLine | undefined, b: EstimateLine | undefined): string[] {
  if (!a) return ["new"];
  if (!b) return ["no longer counted"];
  if (a.source !== "override" && b.source === "override") return [`now set by hand (${b.how.replace(/^set by hand: /, "")})`];
  if (a.source === "override" && b.source !== "override") return ["no longer set by hand"];
  if (a.how !== b.how) return [`${b.how} (was: ${a.how})`];
  return b.source === "override" ? [] : ["today's exchange rates, or costs changed on the trips behind it"];
}

export function explainChange(before: SavedEstimate, now: SavedEstimate, opts: { fullCost?: boolean } = {}): EstimateChange | null {
  if (before.totalUsd === null || now.totalUsd === null) return null;
  // the full cost only where both days worked it out: an estimate saved
  // before it existed is compared on trip costs
  const full = !!opts.fullCost && before.owning !== undefined && now.owning !== undefined;
  const owning0 = full ? before.owning?.usd ?? 0 : 0;
  const owning1 = full ? now.owning?.usd ?? 0 : 0;
  const beforeUsd = r2(before.totalUsd + owning0);
  const nowUsd = r2(now.totalUsd + owning1);

  const keyOf = (l: EstimateLine) => (l.source === "override" ? l.category : l.key.replace(/^set:/, ""));
  const a = new Map(before.lines.map((l) => [keyOf(l), l]));
  const b = new Map(now.lines.map((l) => [keyOf(l), l]));
  const items: ChangeItem[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const l0 = a.get(k);
    const l1 = b.get(k);
    const usd = r2((l1?.usd ?? 0) - (l0?.usd ?? 0));
    if (Math.abs(usd) < MIN_USD) continue;
    const fuel = k === "fuel" && l0?.source !== "override" && l1?.source !== "override";
    items.push({ key: k, label: (l1 ?? l0)!.label, usd, why: fuel ? fuelWhy(before, now) : lineWhy(l0, l1) });
  }
  if (full && Math.abs(owning1 - owning0) >= MIN_USD) {
    const o0 = before.owning;
    const o1 = now.owning;
    const why: string[] = [];
    if (o0 && o1) {
      if (o0.days !== o1.days) why.push(`${o0.days} → ${o1.days} days a trip`);
      if (Math.abs(o1.perDayUsd - o0.perDayUsd) >= 0.01) why.push(`USD ${fmt(o0.perDayUsd)} → ${fmt(o1.perDayUsd)} a day on the road`);
    } else why.push(o1 ? "new" : "no longer counted");
    items.push({ key: "owning", label: "Owning costs", usd: r2(owning1 - owning0), why });
  }
  items.sort((x, y) => Math.abs(y.usd) - Math.abs(x.usd));

  const context: string[] = [];
  if (opts.fullCost && !full) context.push(`trip costs compared: the full cost wasn't worked out on ${dayText(before.computedOn)}`);
  if (now.routeTrips !== before.routeTrips) context.push(`${now.routeTrips - before.routeTrips > 0 ? "+" : ""}${now.routeTrips - before.routeTrips} trips on the route with costs (${before.routeTrips} → ${now.routeTrips})`);
  else if (now.companyTrips !== before.companyTrips) context.push(`${now.companyTrips - before.companyTrips > 0 ? "+" : ""}${now.companyTrips - before.companyTrips} trips with costs across the company`);

  return { fromDay: before.computedOn, toDay: now.computedOn, beforeUsd, nowUsd, usd: r2(nowUsd - beforeUsd), items, context, fullCost: full };
}
