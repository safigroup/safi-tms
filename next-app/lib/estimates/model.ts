// What a trip on each route is likely to cost, worked out from what the
// company's completed trips actually cost -- not from figures typed in.
// Pure and self-contained (no imports, no database): the daily job and the
// Estimator's "work it out again" both feed it the company's data, and it
// can be run on its own to check its arithmetic.
//
// Each kind of cost has its own rule:
// - Fuel: litres needed x today's diesel price where it's bought. Litres =
//   what the route's own trips burned, where at least two had every fill's
//   litres logged; else the route's length x the litres a km of route the
//   company's trips burn (the median over trips with every fill logged --
//   as trips are actually run, one way with a load home on a trip of its
//   own, or there and back); else, until that's measured, there and back at
//   the fleet's km per litre the company sets.
//   Where it's bought = the split between currencies (TZS, ZMW, USD...) seen
//   on the route's trips, else the company's. The price = the newest price
//   for that country dated today or before: the company's own, else the
//   official one (EWURA, ERB) -- where that's a price per town, the towns
//   weighted by where the route's trips filled up, else the main town --
//   and without either, the median paid at the pump lately.
//   Without km per litre or prices, fuel per km from history instead.
// - Border paperwork (border fees, duty, clearing, permits, penalties): per
//   crossing, from every trip that crossed it on any route -- a thin route
//   still gets a solid figure. A cost counts at a crossing when its place
//   names one of the crossing's towns.
// - Everything else: the route's own trips, blended with the company's
//   average while the route has few (weight n / (n + 3)); per km for road
//   costs (tolls, police, parking, repairs, allowances...), taken only from
//   routes of a similar length (half to twice as long), per trip for the
//   rest.
// Costs paid in other currencies are valued at today's exchange rate, so the
// estimate follows the shilling and the kwacha too. A line typed by hand on
// the route (route_cost_templates) replaces the line worked out for it.
//
// Full cost adds the route's share of the company's owning costs (driver
// salaries, insurance, licences, maintenance... -- truck costs, not trip
// costs): what they came to a day a truck spent on a trip over the last 12
// full months, idle days included, times the days a trip on the route takes
// (its own delivered trips' median, else the route's target, else the
// company's days per km). Kept apart from the trip cost, which stays the
// estimate's total.

export type ModelRoute = {
  id: string;
  name: string;
  distance_km: number | null; // one way
  borders: string[] | null;
  target_days?: number | null;
};

export type ModelTrip = {
  id: string;
  route_id: string;
  borders: string[] | null; // the trip's own crossing, when it differs
  revenue_usd: number | null;
  tonnage: number | null;
  volume_cbm: number | null;
  truck_id?: string | null;
  load_date?: string | null;
  // days from loading to delivery (0 = delivered the day it loaded)
  days?: number | null;
};

export type ModelCost = {
  trip_id: string;
  category: string;
  amount: number;
  currency: string;
  amount_usd: number; // at the rate frozen on it, used when today's isn't known
  liters: number | null;
  price_per_liter: number | null;
  location: string | null;
  incurred_on: string;
};

export type ModelFuelPrice = {
  country: string;
  place: string | null;
  price: number;
  currency: string;
  effective_on: string;
  source: string;
  // fetched from a regulator, shared by every company (not the company's own)
  official: boolean;
};

export type ModelOverride = { route_id: string; category: string; amount: number; basis: "per_trip" | "per_km" | "per_tonne" | "per_cbm" };

export type ModelInput = {
  today: string;
  routes: ModelRoute[];
  // completed trips only (delivered or later); those with costs recorded
  // shape the costs, all of them the route's revenue
  trips: ModelTrip[];
  costs: ModelCost[];
  // 1 unit of the currency in USD, today
  ratesToUsd: Record<string, number>;
  fuelPrices: ModelFuelPrice[];
  kmPerLitreSetting: number | null;
  overrides: ModelOverride[];
  // the company's owning costs a day a truck was on a trip (lib/estimates/store.ts)
  owning?: OwningRate | null;
};

export type OwningRate = {
  from: string;
  to: string;
  totalUsd: number;
  tripDays: number; // days trucks were on a trip, summed over the fleet
  trucks: number;
  // USD a trip-day, by truck cost category
  perDayByCategory: Record<string, number>;
};

export type OwningEstimate = {
  usd: number;
  // days a trip on the route keeps a truck, loading and delivery days included
  days: number;
  daysFrom: "route" | "target" | "company";
  daysFromTrips: number;
  perDayUsd: number;
  // USD a trip, by truck cost category
  byCategory: Record<string, number>;
  from: string;
  to: string;
  tripDays: number;
  // driver salaries left out (the reader can't see them)
  salariesHidden?: boolean;
};

export type EstimateLine = {
  key: string;
  category: string; // a cost category, or "border" for a crossing's paperwork
  label: string;
  usd: number;
  how: string;
  source: "fuel" | "crossing" | "route" | "blend" | "company" | "override";
  // a line set by hand: what the model worked out for it
  instead?: number | null;
  // a crossing's paperwork, by category
  parts?: Record<string, number>;
};

export type FuelZone = {
  currency: string;
  country: string | null;
  share: number; // of the litres
  priceUsd: number | null;
  price: number | null;
  priceCurrency: string | null;
  priceFrom: "entered" | "official" | "paid lately" | "paid earlier" | null;
  priceAsOf: string | null;
  // an official price: whose, and the towns behind it with their weight
  // (absent on estimates saved before official prices)
  priceSource?: string | null;
  places?: { place: string; share: number }[] | null;
};

export type FuelAssumptions = {
  method: "litres" | "per_km" | "none";
  // where the litres came from: the route's own trips, the company's litres
  // per km of route, or the company's km per litre there and back
  litresFrom: "route" | "measured" | "setting" | null;
  litresFromTrips: number;
  routeKm: number | null;
  // litres per 100 km of route, as the company's trips run (measured)
  litresPer100Km: number | null;
  measuredFromTrips: number;
  kmPerLitreSetting: number | null;
  litres: number | null;
  zones: FuelZone[];
  sharesFrom: "route" | "company" | null;
  usd: number | null;
};

export type RouteEstimate = {
  routeId: string;
  totalUsd: number | null;
  lowUsd: number | null;
  highUsd: number | null;
  confidence: "good" | "fair" | "low" | "none";
  routeTrips: number;
  companyTrips: number;
  lines: EstimateLine[];
  fuel: FuelAssumptions;
  revenuePerTripUsd: number | null;
  notes: string[];
  // the route's share of owning costs, for the full cost (absent on
  // estimates saved before it, null without owning costs or trip days)
  owning?: OwningEstimate | null;
};

// An estimate as saved for a day (route_estimates), and as the Estimator reads it.
export type SavedEstimate = RouteEstimate & { computedOn: string; computedAt: string };

// Categories ----------------------------------------------------------------

const BORDER_WORK = new Set(["border_fees", "customs_duty", "clearing_agent", "permits", "penalties"]);
// Grow with distance: pooled per km. Everything else (offloading, tracking,
// transfer fees, demurrage, other...) is pooled per trip.
const PER_KM = new Set(["tolls", "weighbridge", "police", "parking", "repairs", "tyres", "driver_allowance", "driver_advance", "escort"]);
const CURRENCY_COUNTRY: Record<string, string> = { TZS: "TZ", ZMW: "ZM", CDF: "CD", USD: "CD", RWF: "RW", UGX: "UG", KES: "KE", BIF: "BI", MWK: "MW" };
const PRIOR_TRIPS = 3; // how many trips the company's average counts as
const MIN_MEASURED_TRIPS = 3;
const MIN_ROUTE_LITRE_TRIPS = 2;
const SIMILAR_LENGTH = 2; // routes half to twice as long count as similar
// litres per km of route a truck could plausibly burn, one way or there
// and back; outside it, fills went unrecorded
const LPK_RANGE: [number, number] = [0.15, 1.8];
const PRICE_LOOKBACK_DAYS = 60;
const MIN_ROUTE_DAY_TRIPS = 2;
const MIN_TRUCK_TRIPS = 3;
// the town whose official price stands for the country when the fills
// don't say where fuel was bought
const REFERENCE_TOWN: Record<string, string> = { TZ: "dar es salaam" };
const PLACE_ALIASES: Record<string, string> = { dsm: "dar es salaam", dar: "dar es salaam" };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const label = (c: string) => cap(c.replace(/_/g, " "));
const r2 = (n: number) => Math.round(n * 100) / 100;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);

// "Tunduma / Nakonde" and "Nakonde / Tunduma" are one crossing.
const towns = (border: string) => border.split("/").map((t) => t.trim().toLowerCase()).filter(Boolean);
const crossingKey = (border: string) => [...towns(border)].sort().join("|");

// Matching a fill's place ("Mbeya, TZ", "DSM") to an official town:
// "Mufindi (Mafinga)" goes by Mufindi or Mafinga; the longest name found
// in the place wins.
const words = (s: string) => ` ${s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;
const namesOf = (place: string) => {
  const m = place.match(/^(.*?)\s*\((.*)\)\s*$/);
  return (m ? [m[1], ...m[2].split("/")] : [place]).map((n) => words(n).trim()).filter((n) => n.length >= 3);
};
function townMatcher(places: string[]) {
  const names = places.flatMap((place) => namesOf(place).map((n) => ({ place, n: ` ${n} ` })));
  const memo = new Map<string, string | null>();
  return (location: string) => {
    if (memo.has(location)) return memo.get(location)!;
    let loc = words(location);
    for (const [a, full] of Object.entries(PLACE_ALIASES)) loc = loc.replace(` ${a} `, ` ${full} `);
    let best: { place: string; n: string } | null = null;
    for (const x of names) if (loc.includes(x.n) && (!best || x.n.length > best.n.length)) best = x;
    memo.set(location, best?.place ?? null);
    return best?.place ?? null;
  };
}

export function estimateRoutes(input: ModelInput): RouteEstimate[] {
  const routeById = new Map(input.routes.map((r) => [r.id, r]));
  const rate = (cur: string) => (cur === "USD" ? 1 : input.ratesToUsd[cur]);
  // a cost in today's dollars
  const usdNow = (c: ModelCost) => {
    const r = rate(c.currency);
    return r !== undefined ? Number(c.amount) * r : Number(c.amount_usd);
  };
  const rtKm = (routeId: string) => {
    const d = routeById.get(routeId)?.distance_km;
    return d && d > 0 ? d * 2 : null;
  };

  const costsByTrip = new Map<string, ModelCost[]>();
  for (const c of input.costs) {
    const list = costsByTrip.get(c.trip_id) ?? [];
    list.push(c);
    costsByTrip.set(c.trip_id, list);
  }
  // only trips with costs recorded say anything about costs
  const trips = input.trips.filter((t) => costsByTrip.has(t.id) && routeById.has(t.route_id));
  const tripCrossings = (t: ModelTrip) => (t.borders?.length ? t.borders : routeById.get(t.route_id)?.borders ?? []) ?? [];

  // Where each border-work cost was paid: a crossing the trip made, when its
  // place names one of the crossing's towns.
  const atCrossing = new Map<ModelCost, string>();
  for (const t of trips) {
    const keys = tripCrossings(t).map((b) => ({ key: crossingKey(b), towns: towns(b) }));
    for (const c of costsByTrip.get(t.id)!) {
      if (!BORDER_WORK.has(c.category) || !c.location) continue;
      const place = c.location.toLowerCase();
      const hit = keys.find((k) => k.towns.some((town) => place.includes(town)));
      if (hit) atCrossing.set(c, hit.key);
    }
  }

  // ---- fuel, company-wide -------------------------------------------------
  const fuelCosts = (t: ModelTrip) => costsByTrip.get(t.id)!.filter((c) => c.category === "fuel");
  // km per litre from trips whose every fill has its litres
  const complete = trips.filter((t) => rtKm(t.route_id) && fuelCosts(t).length && fuelCosts(t).every((c) => c.liters && Number(c.liters) > 0));
  const litresOf = (t: ModelTrip) => sum(fuelCosts(t).map((c) => Number(c.liters)));
  // litres per km of route, the median trip's, as trips are actually run
  const oneWayKm = (t: ModelTrip) => rtKm(t.route_id)! / 2;
  const measuredLpk = complete.length >= MIN_MEASURED_TRIPS ? median(complete.map((t) => litresOf(t) / oneWayKm(t))) : null;
  const lpk = measuredLpk !== null && measuredLpk >= LPK_RANGE[0] && measuredLpk <= LPK_RANGE[1] ? measuredLpk : null;

  // The price of a litre in each currency's country, in today's dollars:
  // the newest price dated today or before -- the company's own if it
  // entered one that day, else the official one -- and failing those, the
  // median paid at the pump lately. An official price per town is weighted
  // by where the given trips (the route's, else the company's) filled up.
  const matchers = new Map<string, ReturnType<typeof townMatcher>>();
  const officialPrice = (country: string, set: ModelFuelPrice[], ts: ModelTrip[], currency: string) => {
    if (set.length === 1) return { price: Number(set[0].price), places: [{ place: set[0].place ?? country, share: 1 }] };
    const key = `${country}|${set[0].effective_on}`;
    if (!matchers.has(key)) matchers.set(key, townMatcher(set.map((p) => p.place ?? "")));
    const match = matchers.get(key)!;
    const priceOf = new Map(set.map((p) => [p.place ?? "", Number(p.price)]));
    const weigh = (pool: ModelTrip[]) => {
      const w = new Map<string, number>();
      for (const c of pool.flatMap(fuelCosts)) {
        if (c.currency !== currency || !c.location) continue;
        const place = match(c.location);
        if (!place) continue;
        const litres = c.liters && Number(c.liters) > 0 ? Number(c.liters) : Number(c.amount) / priceOf.get(place)!;
        if (litres > 0) w.set(place, (w.get(place) ?? 0) + litres);
      }
      return w;
    };
    let w = weigh(ts);
    if (!w.size && ts !== trips) w = weigh(trips);
    const total = sum([...w.values()]);
    if (total > 0) {
      const places = [...w.entries()].map(([place, v]) => ({ place, share: v / total })).sort((a, b) => b.share - a.share);
      return { price: sum(places.map((p) => priceOf.get(p.place)! * p.share)), places };
    }
    const ref = set.find((p) => (p.place ?? "").toLowerCase() === REFERENCE_TOWN[country]);
    if (ref) return { price: Number(ref.price), places: [{ place: ref.place ?? country, share: 1 }] };
    return { price: median(set.map((p) => Number(p.price)))!, places: [] };
  };
  const priceFor = (currency: string, ts: ModelTrip[]) => {
    const country = CURRENCY_COUNTRY[currency] ?? null;
    const dated = input.fuelPrices.filter((p) => p.country === country && p.effective_on <= input.today);
    const newest = dated.reduce((d, p) => (p.effective_on > d ? p.effective_on : d), "");
    const own = dated.find((p) => p.effective_on === newest && !p.official);
    if (own) {
      const r = rate(own.currency);
      if (r !== undefined) return { country, price: Number(own.price), priceCurrency: own.currency, priceUsd: Number(own.price) * r, priceFrom: "entered" as const, priceAsOf: own.effective_on, priceSource: null, places: null };
    }
    const official = dated.filter((p) => p.effective_on === newest && p.official);
    if (country && official.length) {
      // one regulator's prices, in one currency
      const set = official.filter((p) => p.source === official[0].source && p.currency === official[0].currency);
      const r = rate(set[0].currency);
      if (r !== undefined) {
        const { price, places } = officialPrice(country, set, ts, set[0].currency);
        return { country, price: r2(price), priceCurrency: set[0].currency, priceUsd: price * r, priceFrom: "official" as const, priceAsOf: newest, priceSource: set[0].source, places: places.slice(0, 5).map((p) => ({ place: p.place, share: r2(p.share) })) };
      }
    }
    const fills = input.costs
      .filter((c) => c.category === "fuel" && c.currency === currency && c.price_per_liter && Number(c.price_per_liter) > 0)
      .sort((a, b) => b.incurred_on.localeCompare(a.incurred_on));
    const recent = fills.filter((c) => daysBetween(c.incurred_on, input.today) <= PRICE_LOOKBACK_DAYS);
    const pool = recent.length ? recent : fills.slice(0, 5);
    const m = median(pool.map((c) => Number(c.price_per_liter)));
    const r = rate(currency);
    if (m === null || r === undefined) return { country, price: null, priceCurrency: null, priceUsd: null, priceFrom: null, priceAsOf: null, priceSource: null, places: null };
    return { country, price: m, priceCurrency: currency, priceUsd: m * r, priceFrom: recent.length ? ("paid lately" as const) : ("paid earlier" as const), priceAsOf: pool[0].incurred_on, priceSource: null, places: null };
  };

  // which currencies a trip's fuel was bought in, by litres (or by money
  // where litres weren't logged)
  const fuelShares = (ts: ModelTrip[]) => {
    const by = new Map<string, number>();
    const fills = ts.flatMap(fuelCosts);
    const withLitres = fills.filter((c) => c.liters && Number(c.liters) > 0);
    const use = withLitres.length >= Math.max(1, fills.length / 2) ? withLitres : fills;
    for (const c of use) by.set(c.currency, (by.get(c.currency) ?? 0) + (use === withLitres ? Number(c.liters) : usdNow(c)));
    const total = sum([...by.values()]);
    return total > 0 ? [...by.entries()].map(([currency, v]) => ({ currency, share: v / total })).sort((a, b) => b.share - a.share) : [];
  };
  const companyShares = fuelShares(trips);

  // days a trip keeps a truck, per km of route, over the company's
  // delivered trips: for routes without trips of their own
  const dayRates = input.trips
    .map((t) => ({ d: t.days, km: routeById.get(t.route_id)?.distance_km }))
    .filter((x): x is { d: number; km: number } => x.d !== null && x.d !== undefined && x.d >= 0 && !!x.km && x.km > 0)
    .map((x) => (x.d + 1) / x.km);
  const daysPerKm = dayRates.length >= MIN_ROUTE_DAY_TRIPS ? median(dayRates) : null;
  // fuel per round-trip km from history, in today's dollars
  const withKm = trips.filter((t) => rtKm(t.route_id) && fuelCosts(t).length);
  const fuelPerKm = withKm.length ? sum(withKm.map((t) => sum(fuelCosts(t).map(usdNow)))) / sum(withKm.map((t) => rtKm(t.route_id)!)) : null;

  // ---- pooled figures for the other categories -----------------------------
  // what each trip spent by category (fuel and crossing paperwork apart)
  const tripByCat = new Map<string, Map<string, number>>();
  const companyByCat = new Map<string, number>();
  for (const t of trips) {
    const m = new Map<string, number>();
    for (const c of costsByTrip.get(t.id)!) {
      if (c.category === "fuel" || atCrossing.has(c)) continue;
      m.set(c.category, (m.get(c.category) ?? 0) + usdNow(c));
      companyByCat.set(c.category, (companyByCat.get(c.category) ?? 0) + usdNow(c));
    }
    tripByCat.set(t.id, m);
  }

  // each crossing's paperwork per crossing trip, by category
  const crossingTrips = new Map<string, ModelTrip[]>();
  for (const t of trips) for (const b of tripCrossings(t)) {
    const k = crossingKey(b);
    crossingTrips.set(k, [...(crossingTrips.get(k) ?? []), t]);
  }

  return input.routes.map((route) => {
    const notes: string[] = [];
    const km = rtKm(route.id);
    const own = trips.filter((t) => t.route_id === route.id);
    const n = own.length;
    const lines: EstimateLine[] = [];
    if (!km) notes.push("No distance on the route: only figures per trip can be used.");

    // fuel
    const routeShares = fuelShares(own);
    const shares = routeShares.length ? routeShares : companyShares;
    const zones: FuelZone[] = shares.map((s) => ({ currency: s.currency, share: s.share, ...priceFor(s.currency, own.length ? own : trips) }));
    const pricesKnown = zones.length > 0 && zones.every((z) => z.priceUsd !== null);
    const fuel: FuelAssumptions = {
      method: "none",
      litresFrom: null,
      litresFromTrips: 0,
      routeKm: route.distance_km,
      litresPer100Km: lpk !== null ? r2(lpk * 100) : null,
      measuredFromTrips: complete.length,
      kmPerLitreSetting: input.kmPerLitreSetting,
      litres: null,
      zones,
      sharesFrom: routeShares.length ? "route" : companyShares.length ? "company" : null,
      usd: null,
    };
    const ownComplete = complete.filter((t) => t.route_id === route.id);
    const routeLitres = ownComplete.length >= MIN_ROUTE_LITRE_TRIPS ? median(ownComplete.map(litresOf)) : null;
    const d = route.distance_km && route.distance_km > 0 ? route.distance_km : null;
    const litresFrom: FuelAssumptions["litresFrom"] = routeLitres ? "route" : d && lpk !== null ? "measured" : km && input.kmPerLitreSetting ? "setting" : null;
    const litres = litresFrom === "route" ? routeLitres
      : litresFrom === "measured" ? d! * lpk!
      : litresFrom === "setting" ? km! / input.kmPerLitreSetting!
      : null;
    if (litres && pricesKnown) {
      const usd = sum(zones.map((z) => z.share * litres * z.priceUsd!));
      Object.assign(fuel, { method: "litres", litresFrom, litresFromTrips: litresFrom === "route" ? ownComplete.length : litresFrom === "measured" ? complete.length : 0, litres: Math.round(litres), usd: r2(usd) });
      const L = `${Math.round(litres).toLocaleString("en-US")} L`;
      const how = litresFrom === "route" ? `${L}, as this route's trips burn, at today's prices`
        : litresFrom === "measured" ? `${L}: ${d!.toLocaleString("en-US")} km at ${Math.round(lpk! * 100)} L a 100 km, as the company's trips run, at today's prices`
        : `${L}: ${km!.toLocaleString("en-US")} km there and back at ${input.kmPerLitreSetting} km a litre, at today's prices`;
      lines.push({ key: "fuel", category: "fuel", label: "Fuel", usd: r2(usd), source: "fuel", how });
    } else if (km && fuelPerKm !== null) {
      const usd = fuelPerKm * km;
      Object.assign(fuel, { method: "per_km", usd: r2(usd) });
      lines.push({ key: "fuel", category: "fuel", label: "Fuel", usd: r2(usd), source: "company", how: `${(fuelPerKm * 2).toFixed(2)} a km of route, from ${plural(withKm.length, "trip")}` });
      notes.push(litres ? "Fuel from past trips per km: no diesel price yet for where it's bought." : "Fuel from past trips per km: not enough trips with every fill's litres yet. Set the fleet's km per litre to work it out from litres.");
    }

    // border paperwork, per crossing
    for (const b of route.borders ?? []) {
      const key = crossingKey(b);
      const ts = crossingTrips.get(key) ?? [];
      if (!ts.length) {
        notes.push(`No trips across ${b} yet: its paperwork isn't counted.`);
        continue;
      }
      // per crossing trip, by category, so a line set by hand can take its
      // own category out
      const parts: Record<string, number> = {};
      for (const t of ts) for (const c of costsByTrip.get(t.id)!) {
        if (atCrossing.get(c) === key) parts[c.category] = (parts[c.category] ?? 0) + usdNow(c) / ts.length;
      }
      const usd = sum(Object.values(parts));
      if (usd >= 0.5) lines.push({ key: "border:" + key, category: "border", label: `At ${b}`, usd: r2(usd), source: "crossing", how: `border fees, clearing and permits, from ${plural(ts.length, "crossing")}`, parts });
    }

    // everything else, by category
    const routeByCat = new Map<string, number>();
    for (const t of own) for (const c of costsByTrip.get(t.id)!) {
      if (c.category === "fuel" || atCrossing.has(c)) continue;
      routeByCat.set(c.category, (routeByCat.get(c.category) ?? 0) + usdNow(c));
    }
    const cats = new Set([...routeByCat.keys(), ...companyByCat.keys()]);
    const w = n / (n + PRIOR_TRIPS);
    // trips on routes of a similar length, for road costs that grow with km
    const similar = km ? trips.filter((t) => {
      const k = rtKm(t.route_id);
      return k !== null && k >= km / SIMILAR_LENGTH && k <= km * SIMILAR_LENGTH;
    }) : [];
    const similarKm = sum(similar.map((t) => rtKm(t.route_id)!));
    const hasCrossings = (route.borders ?? []).length > 0;
    for (const cat of [...cats].sort()) {
      const routeMean = n ? (routeByCat.get(cat) ?? 0) / n : 0;
      const perKm = PER_KM.has(cat) && km !== null && similarKm > 0;
      const pooled = perKm
        ? (sum(similar.map((t) => tripByCat.get(t.id)!.get(cat) ?? 0)) / similarKm) * km!
        : trips.length ? (companyByCat.get(cat) ?? 0) / trips.length : 0;
      const usd = n ? w * routeMean + (1 - w) * pooled : pooled;
      if (usd < 0.5) continue;
      const company = perKm ? "the company's average per km on similar routes" : "the company's average";
      const how = !n ? company : n >= 10 ? `${plural(n, "trip")} on this route` : `${plural(n, "trip")} on this route, with ${company}`;
      // border paperwork not at one of the route's crossings: the port, the
      // border at the destination...
      const name = BORDER_WORK.has(cat) && hasCrossings ? `${label(cat)}, other places` : label(cat);
      lines.push({ key: cat, category: cat, label: name, usd: r2(usd), source: n ? (n >= 10 ? "route" : "blend") : "company", how });
    }

    // lines typed by hand replace what was worked out for their category
    const avg = (xs: (number | null)[]) => {
      const v = xs.filter((x): x is number => x !== null && x > 0);
      return v.length ? sum(v) / v.length : null;
    };
    for (const o of input.overrides.filter((x) => x.route_id === route.id)) {
      const qty = o.basis === "per_trip" ? 1
        : o.basis === "per_km" ? route.distance_km
        : o.basis === "per_tonne" ? avg(own.map((t) => t.tonnage))
        : avg(own.map((t) => t.volume_cbm));
      if (!qty) {
        notes.push(`${label(o.category)} is set by hand ${o.basis.replace("_", " a ").replace("cbm", "m³")}, but there's no ${o.basis === "per_km" ? "distance" : "average load"} to apply it to.`);
        continue;
      }
      let modelled = 0;
      let found = false;
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i];
        if (l.category === o.category) {
          modelled += l.usd;
          found = true;
          lines.splice(i, 1);
        } else if (l.parts && l.parts[o.category]) {
          // the same paperwork inside a crossing's line
          modelled += l.parts[o.category];
          found = true;
          l.usd = r2(l.usd - l.parts[o.category]);
          delete l.parts[o.category];
          if (l.usd < 0.5) lines.splice(i, 1);
        }
      }
      const unit = o.basis === "per_trip" ? "a trip" : o.basis === "per_km" ? "a km" : o.basis === "per_tonne" ? "a tonne" : "a m³";
      lines.push({ key: "set:" + o.category, category: o.category, label: label(o.category), usd: r2(Number(o.amount) * qty), source: "override", how: `set by hand: ${Number(o.amount).toFixed(2)} ${unit}`, instead: found ? r2(modelled) : null });
    }

    lines.sort((a, b) => b.usd - a.usd);
    const total = lines.length ? r2(sum(lines.map((l) => l.usd))) : null;

    // the spread of what comparable trips cost, scaled to this route's length
    const comparable = n >= 3 ? own : km ? trips.filter((t) => rtKm(t.route_id)) : [];
    const scaled = comparable.map((t) => {
      const tot = sum(costsByTrip.get(t.id)!.map(usdNow));
      return km && rtKm(t.route_id) ? (tot / rtKm(t.route_id)!) * km : tot;
    });
    let low = quantile(scaled, 0.25);
    let high = quantile(scaled, 0.75);
    if (total !== null && low !== null && high !== null) {
      low = Math.min(low, total);
      high = Math.max(high, total);
    }

    // what the route's completed trips earned, costs recorded or not
    const revenue = input.trips.filter((t) => t.route_id === route.id).map((t) => t.revenue_usd).filter((x): x is number => x !== null && x > 0);

    // owning costs: the days a trip takes x what a trip-day costs to own
    let owning: OwningEstimate | null = null;
    if (input.owning && input.owning.tripDays > 0) {
      const routeDays = input.trips.filter((t) => t.route_id === route.id).map((t) => t.days).filter((x): x is number => x !== null && x !== undefined && x >= 0);
      const days = routeDays.length >= MIN_ROUTE_DAY_TRIPS ? { n: median(routeDays)! + 1, from: "route" as const }
        : route.target_days && route.target_days > 0 ? { n: route.target_days, from: "target" as const }
        : route.distance_km && daysPerKm !== null ? { n: Math.max(1, Math.round(daysPerKm * route.distance_km)), from: "company" as const }
        : null;
      if (days) {
        const byCategory: Record<string, number> = {};
        for (const [cat, perDay] of Object.entries(input.owning.perDayByCategory)) if (perDay * days.n >= 0.5) byCategory[cat] = r2(perDay * days.n);
        const perDay = sum(Object.values(input.owning.perDayByCategory));
        owning = {
          usd: r2(perDay * days.n),
          days: days.n,
          daysFrom: days.from,
          daysFromTrips: days.from === "route" ? routeDays.length : 0,
          perDayUsd: r2(perDay),
          byCategory,
          from: input.owning.from,
          to: input.owning.to,
          tripDays: input.owning.tripDays,
        };
      } else {
        notes.push("Full cost: no delivered trips, target days or distance to tell how long a trip takes.");
      }
    }
    const confidence: RouteEstimate["confidence"] = total === null ? "none" : n >= 5 ? "good" : n >= 2 ? "fair" : "low";

    return {
      routeId: route.id,
      totalUsd: total,
      lowUsd: low !== null && total !== null ? r2(low) : null,
      highUsd: high !== null && total !== null ? r2(high) : null,
      confidence,
      routeTrips: n,
      companyTrips: trips.length,
      lines,
      fuel,
      revenuePerTripUsd: revenue.length ? r2(sum(revenue) / revenue.length) : null,
      notes,
      owning,
    };
  });
}

// Each truck's fuel use, from its trips with every fill's litres logged: the
// litres it burned per 100 km of route, as trips are run (one way with a
// load home on a trip of its own, or there and back). Against the fleet,
// each trip is compared with the other trucks' on the same route (where
// it has 3 measured trips; else with the fleet's), so a truck on short
// hauls isn't marked down for them.
export type TruckFuelUse = {
  truckId: string;
  trips: number; // completed trips with costs
  measuredTrips: number;
  litresPer100Km: number | null; // the median measured trip's
  vsFleet: number | null; // +0.12 = 12% more than trucks on the same routes
  lastTripOn: string | null;
};

export function truckFuelUse(input: ModelInput): { fleetLitresPer100Km: number | null; measuredTrips: number; trucks: TruckFuelUse[] } {
  const routeKm = new Map(input.routes.map((r) => [r.id, r.distance_km && r.distance_km > 0 ? r.distance_km : null]));
  const fuelByTrip = new Map<string, ModelCost[]>();
  const hasCosts = new Set<string>();
  for (const c of input.costs) {
    hasCosts.add(c.trip_id);
    if (c.category !== "fuel") continue;
    fuelByTrip.set(c.trip_id, [...(fuelByTrip.get(c.trip_id) ?? []), c]);
  }
  const per100 = new Map<string, number>();
  for (const t of input.trips) {
    const km = routeKm.get(t.route_id);
    const fills = fuelByTrip.get(t.id) ?? [];
    if (!km || !fills.length || !fills.every((c) => c.liters && Number(c.liters) > 0)) continue;
    const lpk = sum(fills.map((c) => Number(c.liters))) / km;
    if (lpk >= LPK_RANGE[0] && lpk <= LPK_RANGE[1]) per100.set(t.id, lpk * 100);
  }
  const fleet = median([...per100.values()]);
  // each route's median, where it has enough measured trips
  const routeMedian = new Map<string, number>();
  const byRoute = new Map<string, number[]>();
  for (const t of input.trips) if (per100.has(t.id)) byRoute.set(t.route_id, [...(byRoute.get(t.route_id) ?? []), per100.get(t.id)!]);
  for (const [r, xs] of byRoute) if (xs.length >= MIN_TRUCK_TRIPS) routeMedian.set(r, median(xs)!);
  const byTruck = new Map<string, ModelTrip[]>();
  for (const t of input.trips) if (t.truck_id && hasCosts.has(t.id)) byTruck.set(t.truck_id, [...(byTruck.get(t.truck_id) ?? []), t]);
  const trucks = [...byTruck.entries()].map(([truckId, ts]) => {
    const measured = ts.filter((t) => per100.has(t.id));
    const enough = measured.length >= MIN_TRUCK_TRIPS;
    const own = enough ? median(measured.map((t) => per100.get(t.id)!)) : null;
    const ratio = enough && fleet ? median(measured.map((t) => per100.get(t.id)! / (routeMedian.get(t.route_id) ?? fleet))) : null;
    return {
      truckId,
      trips: ts.length,
      measuredTrips: measured.length,
      litresPer100Km: own !== null ? Math.round(own * 10) / 10 : null,
      vsFleet: ratio !== null ? Math.round((ratio - 1) * 1000) / 1000 : null,
      lastTripOn: ts.map((t) => t.load_date ?? "").sort().at(-1) || null,
    };
  });
  trucks.sort((a, b) => (b.vsFleet ?? -9) - (a.vsFleet ?? -9) || b.measuredTrips - a.measuredTrips);
  return { fleetLitresPer100Km: fleet !== null ? Math.round(fleet * 10) / 10 : null, measuredTrips: per100.size, trucks };
}
