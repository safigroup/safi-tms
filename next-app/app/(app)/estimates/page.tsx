"use client";

import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createPortal } from "react-dom";
import { toast } from "sonner";

import { m0, m2, today } from "@/lib/format";
import { Letterhead } from "@/lib/components/Company";
import { PageLoading } from "@/lib/components/Loading";
import { PageBand } from "@/lib/components/PageBand";
import { AppDialog } from "@/lib/components/Dialog";
import { estimateTripCost, type CostTemplateLine } from "@/lib/estimates/estimateTripCost";
import type { EstimateLine, SavedEstimate } from "@/lib/estimates/model";
import { explainChange } from "@/lib/estimates/change";
import { t, catLabel, printDate, type PrintLang } from "@/lib/print/translations";
import type { Customer, Route, Truck } from "@/lib/types";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { pickRateCard } from "@/lib/rates/pickRateCard";

// The Estimator: what a trip on each route is likely to cost, worked out
// every day from what the company's trips actually cost, with fuel at
// today's diesel prices and every currency at today's rate
// (lib/estimates/model.ts, saved by /api/cron/route-estimates). One route
// in full -- each line and where it comes from, the fuel behind it, the
// margin at a customer's rate -- or every route side by side. Under "Fuel
// prices": the official diesel prices fetched each morning (EWURA, ERB) and
// how the last check went, prices of the company's own, and the fleet's km
// per litre. Costs can be shown as trip costs or as the full cost, with the
// route's share of owning costs; "What changed" explains a move since a
// day, a week or a month before; "Fuel by truck" ranks the trucks' fuel use,
// and picking a truck prices a route's fuel at its rate.

type FuelPriceRow = { id: string; org_id: string | null; country: string; place: string | null; price: number; currency: string; effective_on: string; source: string; note: string | null; mine: boolean };
// as /api/estimates gives it (lib/fuel/official.ts)
type OfficialStatus = {
  source: "ewura" | "erb";
  name: string;
  country: string;
  currency: string;
  reference: string;
  latest: { effectiveOn: string; places: number; referencePrice: number | null; note: string | null } | null;
  previous: { effectiveOn: string; referencePrice: number | null } | null;
  lastCheck: { checkedAt: string; outcome: "new" | "unchanged" | "failed" | "refused"; noticeTitle: string | null; noticeUrl: string | null; effectiveOn: string | null; readBy: string | null; detail: string | null } | null;
};
type TruckFuelRow = { truckId: string; computedOn: string; trips: number; measuredTrips: number; litresPer100Km: number | null; fleetLitresPer100Km: number | null; vsFleet: number | null; lastTripOn: string | null };
type Api = {
  today: string;
  canEdit: boolean;
  salariesHidden: boolean;
  estimates: SavedEstimate[];
  weekBefore: Record<string, { computedOn: string; totalUsd: number | null }>;
  history: { computedOn: string; totalUsd: number | null }[];
  compare: Partial<Record<"day" | "week" | "month", SavedEstimate>>;
  fuelPrices: FuelPriceRow[];
  official: OfficialStatus[];
  kmPerLitre: number | null;
  truckFuel: TruckFuelRow[];
};
type Basis = "trip" | "full";
type View = "route" | "all" | "trucks";

// A truck's fuel use against other trucks on the same routes, where it's
// measured: the factor its route fuel is priced at (1.12 = 12% more litres).
const MIN_TRUCK_TRIPS = 3;
const truckFactor = (row: TruckFuelRow | undefined) =>
  row && row.vsFleet !== null && row.measuredTrips >= MIN_TRUCK_TRIPS ? 1 + row.vsFleet : null;
// trucks burning this much more than the fleet are worth a look
const HIGH_USE = 0.15;
const OWNING_LABEL: Record<string, string> = { driver_salary: "Driver salaries", insurance: "Insurance", licensing: "Licences", maintenance: "Maintenance", depreciation: "Depreciation", tyres: "Tyres", repairs: "Repairs", other: "Other truck costs" };
const truckName = (t: Truck | undefined) => (t ? (t.fleet_no ? `${t.fleet_no} · ${t.horse_reg}` : t.horse_reg) : "a truck");
const monthYear = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

// What's shown for a route: the saved estimate, with the picked truck's
// fuel use and, for the full cost, the route's share of owning costs.
function shownCost(est: SavedEstimate | null, basis: Basis, factor: number | null) {
  if (!est || est.totalUsd === null) return null;
  const fuelLine = est.lines.find((l) => l.key === "fuel");
  const fuelAdj = factor !== null && fuelLine ? Math.round(fuelLine.usd * (factor - 1) * 100) / 100 : 0;
  const owning = basis === "full" ? est.owning?.usd ?? 0 : 0;
  const add = fuelAdj + owning;
  return {
    trip: Math.round((est.totalUsd + fuelAdj) * 100) / 100,
    total: Math.round((est.totalUsd + add) * 100) / 100,
    low: est.lowUsd !== null ? est.lowUsd + add : null,
    high: est.highUsd !== null ? est.highUsd + add : null,
    fuelAdj,
    owning,
  };
}

const COUNTRIES: [string, string][] = [["TZ", "Tanzania"], ["ZM", "Zambia"], ["CD", "DR Congo"], ["RW", "Rwanda"], ["UG", "Uganda"], ["KE", "Kenya"], ["BI", "Burundi"], ["MW", "Malawi"]];
const COUNTRY_NAME = Object.fromEntries(COUNTRIES);
const CURRENCY_PLACE: Record<string, string> = { TZS: "Tanzania", ZMW: "Zambia", CDF: "DR Congo", USD: "in USD (Congo, borders)", RWF: "Rwanda", UGX: "Uganda", KES: "Kenya", BIF: "Burundi", MWK: "Malawi" };
const CONFIDENCE: Record<SavedEstimate["confidence"], { label: string; cls: string }> = {
  good: { label: "Good", cls: "good" },
  fair: { label: "Fair", cls: "warn" },
  low: { label: "Low", cls: "bad" },
  none: { label: "No estimate", cls: "grey" },
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const pct = (a: number, b: number) => `${a >= b ? "+" : "−"}${Math.abs(((a - b) / b) * 100).toFixed(1)}%`;
const SOURCE_PRICE: Record<string, string> = { ewura: "EWURA cap", erb: "ERB pump price" };
// a notice more than this old means the regulator's next one is late, or
// wasn't found
const OFFICIAL_LATE_DAYS = 40;
const daysOld = (iso: string, todayIso: string) => Math.round((Date.parse(todayIso + "T00:00:00Z") - Date.parse(iso + "T00:00:00Z")) / 86_400_000);
const n2 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
// "Dar es Salaam 78% · Mbeya 18%"
const placesLine = (places: { place: string; share: number }[] | null | undefined) =>
  places && places.length > 1 ? places.map((p) => `${p.place} ${Math.round(p.share * 100)}%`).join(" · ") : places?.length === 1 && places[0].place !== "National" ? places[0].place : "";
function priceFromText(z: SavedEstimate["fuel"]["zones"][number]) {
  if (z.priceFrom === "entered") return `entered, from ${day(z.priceAsOf!)}`;
  if (z.priceFrom === "official") return `${SOURCE_PRICE[z.priceSource ?? ""] ?? "official"}, from ${day(z.priceAsOf!)}`;
  if (z.priceFrom === "paid lately") return "what drivers paid lately";
  if (z.priceFrom === "paid earlier") return `paid ${day(z.priceAsOf!)}`;
  return "—";
}

function basedOn(e: SavedEstimate) {
  if (e.confidence === "none") return "no trips with costs yet";
  if (!e.routeTrips) return `the company's ${e.companyTrips} trips`;
  return `${e.routeTrips} trip${e.routeTrips === 1 ? "" : "s"} on this route${e.routeTrips < 10 ? `, ${e.companyTrips} in all` : ""}`;
}

export default function EstimatesPage() {
  // The company's data, shared with every page (lib/components/Bootstrap.tsx).
  const boot = useBootstrap();
  const { data } = boot;
  const loadError = bootstrapProblem(boot);
  const router = useRouter();
  // ?route=, ?tonnage= open it filled in (Quote requests -> Make an estimate); ?view=all, every route.
  const searchParams = useSearchParams();
  const [view, setView] = useState<View>(() => (searchParams.get("view") === "all" ? "all" : searchParams.get("view") === "trucks" ? "trucks" : "route"));
  const [basis, setBasisState] = useState<Basis>(() => (typeof window !== "undefined" && window.localStorage.getItem("es-basis") === "full" ? "full" : "trip"));
  const setBasis = (b: Basis) => {
    setBasisState(b);
    try {
      window.localStorage.setItem("es-basis", b);
    } catch {
      // private browsing: the choice lasts this visit
    }
  };
  const [truckId, setTruckId] = useState("");
  const [routeId, setRouteId] = useState(() => searchParams.get("route") ?? "");
  const [customerId, setCustomerId] = useState("");
  const [tonnage, setTonnage] = useState(() => {
    const n = Number(searchParams.get("tonnage"));
    return Number.isFinite(n) && n > 0 ? String(n) : "";
  });
  const [volumeCbm, setVolumeCbm] = useState("");
  const [api, setApi] = useState<Api | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [fuelOpen, setFuelOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printLang, setPrintLang] = useState<PrintLang>("en");
  const timeZone = useCompanyTimeZone();

  // The first route, until one is picked.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a default once the routes are in
    if (data?.routes.length) setRouteId((cur) => (cur && data.routes.some((r) => r.id === cur) ? cur : data.routes.filter((r) => r.is_active !== false)[0]?.id ?? data.routes[0].id));
  }, [data]);

  const load = useCallback(async (id: string) => {
    const res = await fetch(`/api/estimates${id ? `?route=${id}` : ""}`).catch(() => null);
    const body = res ? await res.json().catch(() => null) : null;
    if (!res?.ok || !body) {
      setApiError(body?.error ?? "Couldn't load the estimates. Try again.");
      return;
    }
    setApiError(null);
    setApi(body);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the figures (and this route's history) when the route changes
    if (routeId) void load(routeId);
  }, [routeId, load]);

  useEffect(() => {
    if (printing) window.print();
  }, [printing]);

  useEffect(() => {
    // French by default for a DRC customer; either can be picked to print.
    const country = data?.customers.find((c) => c.id === customerId)?.country;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting the print-language default when the selected customer changes
    setPrintLang(country === "CD" ? "fr" : "en");
  }, [customerId, data]);

  async function workItOut() {
    setWorking(true);
    const res = await fetch("/api/estimates", { method: "POST" }).catch(() => null);
    setWorking(false);
    if (!res?.ok) return toast.error("Couldn't work them out again. Try again.");
    toast.success("Worked out again with today's prices and rates");
    await load(routeId);
  }

  function pickView(v: View, id?: string) {
    setView(v);
    if (id) setRouteId(id);
    const qs = new URLSearchParams();
    if (v !== "route") qs.set("view", v);
    else if (id ?? routeId) qs.set("route", id ?? routeId);
    router.replace(`/estimates?${qs}`, { scroll: false });
  }

  if (!data || (!api && !apiError)) return <PageLoading kicker="Estimator" figs={3} body="split" />;

  const activeRoutes = data.routes.filter((r) => r.is_active !== false);
  const route = data.routes.find((r) => r.id === routeId) ?? null;
  const est = api?.estimates.find((e) => e.routeId === routeId) ?? null;

  // Revenue: the customer's rate card, else what the route's trips earned.
  const tonnageNum = parseFloat(tonnage);
  const volumeNum = parseFloat(volumeCbm);
  const quantities = {
    distanceKm: route?.distance_km ?? null,
    tonnage: Number.isFinite(tonnageNum) && tonnageNum > 0 ? tonnageNum : null,
    volumeCbm: Number.isFinite(volumeNum) && volumeNum > 0 ? volumeNum : null,
  };
  const customer = data.customers.find((c) => c.id === customerId) ?? null;
  const ratePick = customerId && routeId ? pickRateCard(data.rateCards, { customerId, routeId, onDate: today(timeZone) }) : null;
  const matchedRate = ratePick?.card ?? null;
  const rated = matchedRate
    ? estimateTripCost([{ category: "revenue", amount: matchedRate.rate_amount, currency: matchedRate.rate_currency, basis: matchedRate.rate_basis as CostTemplateLine["basis"] }], quantities)
    : null;
  const revenue = rated && !rated.incomplete ? rated.total : !customerId ? est?.revenuePerTripUsd ?? null : null;
  const revenueNote = rated && !rated.incomplete
    ? `at ${customer?.name}'s rate`
    : customerId
      ? ratePick?.ambiguous ? "a rate per commodity: no single figure" : rated?.incomplete ? "enter the tonnage or volume" : "no rate card for this route"
      : est?.revenuePerTripUsd ? "what its trips earned, on average" : "pick a customer";
  const truckRow = api?.truckFuel.find((t) => t.truckId === truckId);
  const factor = truckFactor(truckRow);
  const cost = shownCost(est, basis, factor);
  const margin = revenue !== null && cost ? revenue - cost.total : null;
  const hasOwning = !!api?.estimates.some((e) => e.owning);
  const full = basis === "full" && hasOwning;
  const costLabel = full ? "Full cost a trip" : "Estimated cost a trip";

  const allFigs = api ? (() => {
    const ok = api.estimates.filter((e) => e.totalUsd !== null && activeRoutes.some((r) => r.id === e.routeId));
    const below = ok.filter((e) => e.revenuePerTripUsd !== null && e.revenuePerTripUsd < shownCost(e, basis, null)!.total).length;
    return [
      { key: "routes", k: "Routes estimated", v: `${ok.length} of ${activeRoutes.length}`, n: "every active route with any trips to go on" },
      { key: "good", k: "Good confidence", v: String(ok.filter((e) => e.confidence === "good").length), n: "5 or more trips on the route" },
      { key: "below", k: "Earning less than cost", v: String(below), tone: below ? ("bad" as const) : undefined, n: full ? "on what their trips earned, at full cost" : "on what their trips earned" },
    ];
  })() : undefined;
  const truckFigs = api ? (() => {
    const measured = api.truckFuel.filter((t) => t.litresPer100Km !== null && t.measuredTrips >= MIN_TRUCK_TRIPS);
    const fleet = api.truckFuel.find((t) => t.fleetLitresPer100Km !== null)?.fleetLitresPer100Km ?? null;
    const high = measured.filter((t) => (truckFactor(t) ?? 1) - 1 > HIGH_USE).length;
    return [
      { key: "fleet", k: "The fleet's fuel use", v: fleet !== null ? `${fleet} L` : "—", n: "a 100 km of route, the median trip" },
      { key: "measured", k: "Trucks measured", v: `${measured.length} of ${api.truckFuel.length}`, n: `${MIN_TRUCK_TRIPS} trips with every fill's litres logged` },
      { key: "high", k: "Well above the rest", v: String(high), tone: high ? ("bad" as const) : undefined, n: `over ${Math.round(HIGH_USE * 100)}% more than trucks on the same routes` },
    ];
  })() : undefined;

  return (
    <>
      {loadError || apiError ? <div className="note bad">{loadError || apiError}</div> : null}
      <PageBand
        kicker="Estimator"
        title={view === "all" ? "All routes" : view === "trucks" ? "Fuel by truck" : route ? route.name : "Pick a route"}
        sub={view === "trucks"
          ? "Each truck's litres a 100 km of route, from its trips with every fill's litres logged, against other trucks on the same routes"
          : view === "all"
          ? "What a trip on each route is likely to cost, worked out every day from your trips, today's diesel prices and exchange rates"
          : route
            ? [route.distance_km ? `${route.distance_km.toLocaleString("en-US")} km one way` : "no distance on file", route.borders?.length ? `via ${route.borders.join(" → ")}` : null, est ? `worked out ${est.computedOn === api?.today ? "today" : day(est.computedOn)}` : null].filter(Boolean).join(" · ")
            : undefined}
        tabs={[{ key: "route", label: "One route" }, { key: "all", label: "All routes", count: activeRoutes.length }, { key: "trucks", label: "Fuel by truck" }]}
        tab={view}
        onTab={(k) => pickView(k as View)}
        actions={
          <>
            {hasOwning && view !== "trucks" ? (
              <span className="es-basis" role="group" aria-label="Costs shown">
                <button className={"chip" + (!full ? " on" : "")} type="button" aria-pressed={!full} onClick={() => setBasis("trip")}>Trip costs</button>
                <button className={"chip" + (full ? " on" : "")} type="button" aria-pressed={full} onClick={() => setBasis("full")} title="With the route's share of owning costs: salaries, insurance, licences...">Full cost</button>
              </span>
            ) : null}
            <button className="act" type="button" onClick={() => setFuelOpen(true)}>Fuel prices</button>
            <button className="act" type="button" disabled={working} onClick={workItOut}>{working ? "Working out…" : "Work out again"}</button>
            {view === "route" && est?.totalUsd != null ? (
              <>
                <button className={"chip" + (printLang === "en" ? " on" : "")} type="button" aria-pressed={printLang === "en"} onClick={() => setPrintLang("en")}>EN</button>
                <button className={"chip" + (printLang === "fr" ? " on" : "")} type="button" aria-pressed={printLang === "fr"} onClick={() => setPrintLang("fr")}>FR</button>
                <button className="ops-cta" type="button" onClick={() => setPrinting(true)}>Print / PDF</button>
              </>
            ) : null}
          </>
        }
        figs={view === "trucks" ? truckFigs : view === "all" ? allFigs : route ? [
          {
            key: "cost",
            k: costLabel,
            v: cost ? m2(cost.total) : "—",
            n: cost && est
              ? full && est.owning ? `trip costs ${m0(cost.trip)} + owning ${m0(est.owning.usd)}`
                : cost.low !== null && cost.high !== null ? `trips like it: ${m0(cost.low)}–${m0(cost.high).replace("USD ", "")}` : basedOn(est)
              : "no trips with costs to go on yet",
          },
          { key: "revenue", k: "Revenue a trip", v: revenue !== null ? m2(revenue) : "—", n: revenueNote },
          {
            key: "margin",
            k: "Margin",
            v: margin !== null ? m2(margin) : "—",
            tone: margin === null ? undefined : margin >= 0 ? "pos" : "bad",
            n: margin !== null && revenue ? `${((margin / revenue) * 100).toFixed(1)}% of revenue` : "needs a revenue figure",
          },
        ] : undefined}
      />

      {view === "all" ? (
        <AllRoutes api={api} routes={activeRoutes} basis={full ? "full" : "trip"} onOpen={(id) => pickView("route", id)} />
      ) : view === "trucks" ? (
        <TruckFuel api={api} trucks={data.trucks} />
      ) : (
        <div className="grid es-grid">
          <div className="panel">
            <div className="panel-head">
              <h2>Cost breakdown</h2>
              {est ? <span className={"pill " + CONFIDENCE[est.confidence].cls} title={`Based on ${basedOn(est)}`}>{CONFIDENCE[est.confidence].label} confidence</span> : null}
            </div>
            {!route ? <div className="empty">Pick a route.</div> : !est || est.totalUsd === null ? (
              <div className="panel-body">
                <div className="d-hint">No trips with costs recorded yet to work this route out from{route.distance_km ? "" : ", and no distance on the route"}. Record a few trips&apos; costs on the Cost docket and it&apos;s worked out the next morning.</div>
                {est?.notes.length ? <ul className="es-notes">{est.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
              </div>
            ) : (
              <EstimateLines est={est} full={full} factor={factor} truck={factor !== null ? data.trucks.find((t) => t.id === truckId) : undefined} salariesHidden={!!api?.salariesHidden} />
            )}
          </div>
          <div className="es-side">
            <div className="panel">
              <div className="panel-head"><h2>Trip details</h2></div>
              <div className="panel-body">
                <div className="field">
                  <label htmlFor="eRoute">Route</label>
                  <select id="eRoute" value={routeId} onChange={(e) => pickView("route", e.target.value)}>
                    {activeRoutes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="eCustomer">Customer (optional)</label>
                  <select id="eCustomer" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                    <option value="">— what the route&apos;s trips earned —</option>
                    {data.customers.filter((c) => c.is_active !== false).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <div className="hint">Revenue and margin at their rate card for this route.</div>
                </div>
                <div className="row">
                  <div className="field">
                    <label htmlFor="eTon">Tonnage (t)</label>
                    <input id="eTon" type="number" step="0.001" min="0" value={tonnage} onChange={(e) => setTonnage(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="eVol">Volume (m³)</label>
                    <input id="eVol" type="number" step="0.001" min="0" value={volumeCbm} onChange={(e) => setVolumeCbm(e.target.value)} />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="eTruck">Truck (optional)</label>
                  <select id="eTruck" value={truckId} onChange={(e) => setTruckId(e.target.value)}>
                    <option value="">— the fleet&apos;s fuel use —</option>
                    {data.trucks.filter((t) => t.is_active).map((t) => {
                      const f = truckFactor(api?.truckFuel.find((x) => x.truckId === t.id));
                      return <option key={t.id} value={t.id}>{truckName(t)}{f !== null ? ` · ${pct(f, 1)} fuel` : " · not measured"}</option>;
                    })}
                  </select>
                  <div className="hint">
                    {est && !est.lines.some((l) => l.key === "fuel") && est.lines.some((l) => l.category === "fuel")
                      ? "Fuel is set by hand on this route: a truck doesn't change it."
                      : truckId && factor === null ? "Not measured yet: its fuel is priced at the fleet's use." : "Prices the fuel at the truck's own use, where measured."}
                  </div>
                </div>
              </div>
            </div>
            {est && est.totalUsd !== null ? <WhatChanged api={api!} est={est} full={full} /> : null}
            {est && est.fuel.method !== "none" ? <FuelCard est={est} onPrices={() => setFuelOpen(true)} /> : null}
          </div>
        </div>
      )}

      {fuelOpen && api ? (
        <FuelPricesDialog
          api={api}
          currencies={Array.from(new Set(["USD", ...data.fx.map((r) => r.currency)]))}
          onClose={() => setFuelOpen(false)}
          onChanged={() => load(routeId)}
        />
      ) : null}
      {printing && route && est ? (
        <EstimatePrintSheet route={route} customer={customer} est={est} cost={cost} full={full} revenue={revenue} margin={margin} lang={printLang} onDone={() => setPrinting(false)} />
      ) : null}
    </>
  );
}

// One route's lines, biggest first; the smallest folded together. With the
// full cost, the route's share of owning costs below them; with a truck
// picked, the fuel at its own use.
function EstimateLines({ est, full, factor, truck, salariesHidden }: { est: SavedEstimate; full: boolean; factor: number | null; truck?: Truck; salariesHidden: boolean }) {
  const [open, setOpen] = useState(false);
  const cost = shownCost(est, full ? "full" : "trip", factor)!;
  const total = est.totalUsd ?? 0;
  const lines = est.lines.map((l) => (l.key === "fuel" && cost.fuelAdj ? { ...l, usd: Math.round((l.usd + cost.fuelAdj) * 100) / 100, how: `${l.how} · at ${truckName(truck)}'s use, ${pct(factor!, 1)} on trucks on the same routes` } : l));
  const small = (l: EstimateLine) => l.source !== "override" && l.usd < total * 0.02;
  const big = lines.filter((l) => !small(l));
  const rest = lines.filter(small);
  const shown = open ? lines : big;
  const o = full ? est.owning : null;
  const daysHow = o
    ? o.daysFrom === "route" ? `the median of ${o.daysFromTrips} delivered trips on the route` : o.daysFrom === "target" ? "the route's target days" : "the company's days per km"
    : "";

  return (
    <div className="panel-body">
      <ul className="es-lines">
        {shown.map((l) => (
          <li key={l.key} className={l.source === "override" ? "set" : ""}>
            <div>
              <div className="es-l">{l.label}</div>
              <div className="es-how">
                {l.how}
                {l.source === "override" && l.instead != null ? <> · <b>worked out from trips: {m2(l.instead)}</b></> : null}
              </div>
            </div>
            <div className="es-amt">{m2(l.usd)}</div>
          </li>
        ))}
        {rest.length && !open ? (
          <li className="es-rest">
            <button type="button" className="bl-linkbtn" onClick={() => setOpen(true)}>{rest.length} smaller costs: {rest.map((l) => l.label.toLowerCase()).join(", ")}</button>
            <div className="es-amt">{m2(rest.reduce((s, l) => s + l.usd, 0))}</div>
          </li>
        ) : null}
      </ul>
      {o ? (
        <>
          <div className="es-sub"><span>Trip costs</span><b>{m2(cost.trip)}</b></div>
          <div className="es-owning">
            <div className="es-owning-head">
              <div>
                <div className="es-l">Owning costs</div>
                <div className="es-how">
                  {o.days} {o.days === 1 ? "day" : "days"} a trip ({daysHow}) at {m2(o.perDayUsd)} a day on the road: truck costs from {monthYear(o.from)} to {monthYear(o.to)}, over the {o.tripDays.toLocaleString("en-US")} days trucks were on trips, idle days included; insurance and licences spread over the year they cover{o.salariesHidden ? " · without driver salaries" : ""}
                </div>
              </div>
              <div className="es-amt">{m2(o.usd)}</div>
            </div>
            <ul className="es-lines es-owning-lines">
              {Object.entries(o.byCategory).sort((a, b) => b[1] - a[1]).map(([cat, usd]) => (
                <li key={cat}><div className="es-how">{OWNING_LABEL[cat] ?? cat.replace(/_/g, " ")}</div><div className="es-amt">{m2(usd)}</div></li>
              ))}
            </ul>
          </div>
        </>
      ) : null}
      <div className="es-total"><span>{o ? "Full cost a trip" : "Estimated cost a trip"}</span><b>{m2(o ? cost.total : cost.trip)}</b></div>
      <div className="es-meta">
        {cost.low !== null && cost.high !== null ? <div>Trips like this have cost <b>{m0(cost.low - (o ? o.usd : 0))}–{m0(cost.high - (o ? o.usd : 0)).replace("USD ", "")}</b> in trip costs, valued at today&apos;s rates (the middle half of them).</div> : null}
        <div>Based on {basedOn(est)}. {est.routeTrips < 5 && est.routeTrips > 0 ? "While a route has few trips, its figures are blended with the company's." : null}</div>
        {full && !est.owning ? <div>No owning costs to add: none recorded in the last 12 months, or no trips to spread them over.</div> : null}
        {full && salariesHidden && est.owning ? <div>Driver salaries are left out: only owners, admins and finance see them.</div> : null}
      </div>
      {est.notes.length ? <ul className="es-notes">{est.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
    </div>
  );
}

// Why the estimate moved since a day, a week or a month before, with the
// last 90 days drawn under it.
function WhatChanged({ api, est, full }: { api: Api; est: SavedEstimate; full: boolean }) {
  const options = (["day", "week", "month"] as const).filter((k) => api.compare[k]);
  const [pick, setPick] = useState<"day" | "week" | "month" | null>(null);
  const k = pick && api.compare[pick] ? pick : options.includes("week") ? "week" : options[0] ?? null;
  const before = k ? api.compare[k]! : null;
  const change = before ? explainChange(before, est, { fullCost: full }) : null;
  const points = api.history.filter((h) => h.totalUsd !== null) as { computedOn: string; totalUsd: number }[];
  const LABEL = { day: "Yesterday", week: "A week ago", month: "A month ago" };

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>What changed</h2>
        {options.length > 1 ? (
          <span className="es-basis" role="group" aria-label="Compared with">
            {options.map((o) => <button key={o} type="button" className={"chip" + (o === k ? " on" : "")} aria-pressed={o === k} onClick={() => setPick(o)}>{LABEL[o]}</button>)}
          </span>
        ) : null}
      </div>
      <div className="panel-body">
        {!change ? (
          <div className="d-hint">{points.length ? `Worked out since ${day(points[0].computedOn)}: what changed shows from the day after.` : "What changed shows once there's an earlier day's estimate."}</div>
        ) : (
          <>
            <div className="es-change-head">
              {Math.abs(change.usd) < 0.5 ? <>No change since {day(change.fromDay)}: <b>{m2(change.nowUsd)}</b></> : (
                <>
                  <b className={change.usd > 0 ? "es-neg" : "es-pos"}>{change.usd > 0 ? "+" : "−"}{m2(Math.abs(change.usd))}</b> ({pct(change.nowUsd, change.beforeUsd)}) since {day(change.fromDay)}: {m0(change.beforeUsd)} → {m0(change.nowUsd)}{full && !change.fullCost ? " in trip costs" : ""}
                </>
              )}
            </div>
            {change.items.length ? (
              <ul className="es-change">
                {change.items.slice(0, 6).map((i) => (
                  <li key={i.key}>
                    <div className="es-change-row"><span>{i.label}</span><span className={i.usd > 0 ? "es-neg" : "es-pos"}>{i.usd > 0 ? "+" : "−"}{m2(Math.abs(i.usd))}</span></div>
                    {i.why.map((w) => <div key={w} className="es-how">{w}</div>)}
                  </li>
                ))}
              </ul>
            ) : null}
            {change.context.length ? <div className="es-how">{change.context.join(" · ")}</div> : null}
          </>
        )}
        {points.length >= 2 ? <Spark points={points} /> : null}
      </div>
    </div>
  );
}

// The estimate over the last 90 days.
function Spark({ points }: { points: { computedOn: string; totalUsd: number }[] }) {
  const w = 320, h = 48;
  const vals = points.map((p) => p.totalUsd);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const x = (i: number) => (i / (points.length - 1)) * (w - 8) + 4;
  const y = (v: number) => (hi === lo ? h / 2 : h - 6 - ((v - lo) / (hi - lo)) * (h - 12));
  return (
    <figure className="es-spark">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`The estimate from ${m2(vals[0])} on ${day(points[0].computedOn)} to ${m2(vals[vals.length - 1])} today`}>
        <polyline fill="none" stroke="currentColor" strokeWidth="2" points={points.map((p, i) => `${x(i)},${y(p.totalUsd)}`).join(" ")} />
      </svg>
      <figcaption>{day(points[0].computedOn)}: {m0(vals[0])} · today: {m0(vals[vals.length - 1])}</figcaption>
    </figure>
  );
}

// The fuel behind the estimate: how many litres, bought where, at what price.
function FuelCard({ est, onPrices }: { est: SavedEstimate; onPrices: () => void }) {
  const f = est.fuel;
  const basis = f.method === "per_km"
    ? "From what fuel has cost a km on past trips: there's no litres-and-price figure yet (see the note)."
    : f.litresFrom === "route" ? `${(f.litres ?? 0).toLocaleString("en-US")} L: what this route's trips burn (${f.litresFromTrips} trips with every fill's litres logged).`
    : f.litresFrom === "measured" ? `${(f.litres ?? 0).toLocaleString("en-US")} L: ${f.routeKm?.toLocaleString("en-US")} km at ${f.litresPer100Km} L a 100 km of route, as the company's trips run (${f.litresFromTrips} trips measured).`
    : `${(f.litres ?? 0).toLocaleString("en-US")} L: ${((f.routeKm ?? 0) * 2).toLocaleString("en-US")} km there and back at ${f.kmPerLitreSetting} km a litre (the figure set under Fuel prices).`;
  return (
    <div className="panel">
      <div className="panel-head"><h2>Fuel</h2><span className="r-min">{f.usd !== null ? m2(f.usd) : ""}</span></div>
      <div className="panel-body">
        <p className="es-fuel-basis">{basis}</p>
        {f.method === "litres" && f.zones.length ? (
          <table className="es-zones">
            <thead><tr><th scope="col">Bought</th><th scope="col" className="num">Share</th><th scope="col" className="num">A litre</th><th scope="col">Price from</th></tr></thead>
            <tbody>
              {f.zones.map((z) => (
                <tr key={z.currency}>
                  <td>{CURRENCY_PLACE[z.currency] ?? z.currency}</td>
                  <td className="num">{Math.round(z.share * 100)}%</td>
                  <td className="num">{z.price !== null ? <>{z.price.toLocaleString("en-US", { maximumFractionDigits: 2 })} {z.priceCurrency}<div className="es-how">{m2(z.priceUsd ?? 0)}</div></> : "—"}</td>
                  <td className="es-how">{priceFromText(z)}{placesLine(z.places) ? <div>{placesLine(z.places)}</div> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <button type="button" className="bl-linkbtn" onClick={onPrices}>Diesel prices and fuel use</button>
      </div>
    </div>
  );
}

// Every route side by side, at trip costs or the full cost.
function AllRoutes({ api, routes, basis, onOpen }: { api: Api | null; routes: Route[]; basis: Basis; onOpen: (routeId: string) => void }) {
  if (!api) return null;
  const byRoute = new Map(api.estimates.map((e) => [e.routeId, e]));
  const costOf = (e: SavedEstimate | null) => shownCost(e, basis, null);
  const rows = routes.map((r) => ({ r, e: byRoute.get(r.id) ?? null })).sort((a, b) => (costOf(b.e)?.total ?? -1) - (costOf(a.e)?.total ?? -1));
  return (
    <div className="panel">
      <div className="rec-scroll">
        <table className="rec-table bl-table es-all">
          <thead>
            <tr>
              <th scope="col" style={{ width: "24%" }}>Route</th>
              <th scope="col" style={{ width: "13%", textAlign: "right" }}>{basis === "full" ? "Full cost" : "Estimated cost"}</th>
              <th scope="col" style={{ width: "15%", textAlign: "right" }}>Trips like it</th>
              <th scope="col" style={{ width: "16%" }}>Based on</th>
              <th scope="col" style={{ width: "11%", textAlign: "right" }}>Revenue a trip</th>
              <th scope="col" style={{ width: "11%", textAlign: "right" }}>Margin</th>
              <th scope="col" style={{ width: "10%", textAlign: "right" }}>Since last week</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ r, e }) => {
              const c = costOf(e);
              const margin = c && e?.revenuePerTripUsd != null ? e.revenuePerTripUsd - c.total : null;
              const before = api.weekBefore[r.id];
              return (
                <tr key={r.id} className="go" onClick={() => onOpen(r.id)}>
                  <td data-label="Route">
                    <div className="rec-a">{r.name}</div>
                    <div className="rec-sub">{r.distance_km ? `${r.distance_km.toLocaleString("en-US")} km` : "no distance"}{r.borders?.length ? ` · via ${r.borders.join(", ")}` : ""}</div>
                  </td>
                  <td data-label={basis === "full" ? "Full cost" : "Estimated cost"} style={{ textAlign: "right" }}>
                    <span className="rec-num">{c ? m2(c.total) : "—"}</span>
                    {basis === "full" && c && e?.owning ? <div className="rec-sub">owning {m0(e.owning.usd)}, {e.owning.days} d</div> : null}
                  </td>
                  <td data-label="Trips like it" style={{ textAlign: "right" }}><span className="rec-sub">{c && c.low !== null && c.high !== null ? `${m0(c.low)}–${m0(c.high).replace("USD ", "")}` : "—"}</span></td>
                  <td data-label="Based on">{e ? <><span className={"pill " + CONFIDENCE[e.confidence].cls}>{CONFIDENCE[e.confidence].label}</span><div className="rec-sub">{basedOn(e)}</div></> : <span className="rec-sub">not worked out yet</span>}</td>
                  <td data-label="Revenue a trip" style={{ textAlign: "right" }}><span className="rec-num">{e?.revenuePerTripUsd != null ? m2(e.revenuePerTripUsd) : "—"}</span></td>
                  <td data-label="Margin" style={{ textAlign: "right" }}><span className={"rec-num " + (margin === null ? "" : margin >= 0 ? "es-pos" : "es-neg")}>{margin !== null ? m2(margin) : "—"}</span></td>
                  <td data-label="Since last week" style={{ textAlign: "right" }}><span className="rec-sub">{before?.totalUsd != null && e?.totalUsd != null ? pct(e.totalUsd, before.totalUsd) : "—"}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="panel-body es-foot">
        Revenue and margin are what each route&apos;s completed trips earned on average; pick a customer on a route to see their rate. Costs paid in shillings or kwacha are valued at today&apos;s exchange rate.
        {basis === "full" ? " The full cost adds each route's share of owning costs: what the trucks cost a day on the road, times the days a trip takes." : ""}
        {basis === "full" && api.salariesHidden ? " Driver salaries are left out." : ""} Since last week compares trip costs.
      </div>
    </div>
  );
}

// Each truck's fuel use against the fleet's, highest first.
function TruckFuel({ api, trucks }: { api: Api | null; trucks: Truck[] }) {
  if (!api) return null;
  const byId = new Map(trucks.map((t) => [t.id, t]));
  const fleet = api.truckFuel.find((t) => t.fleetLitresPer100Km !== null)?.fleetLitresPer100Km ?? null;
  const rows = [...api.truckFuel].sort((a, b) => (truckFactor(b) ?? -1) - (truckFactor(a) ?? -1) || b.measuredTrips - a.measuredTrips);
  if (!rows.length) {
    return <div className="panel"><div className="panel-body"><div className="d-hint">No trucks measured yet: it takes completed trips with costs on the Cost docket. Worked out each morning with the estimates.</div></div></div>;
  }
  return (
    <div className="panel">
      <div className="rec-scroll">
        <table className="rec-table bl-table es-trucks">
          <thead>
            <tr>
              <th scope="col" style={{ width: "30%" }}>Truck</th>
              <th scope="col" style={{ width: "16%", textAlign: "right" }}>Litres a 100 km</th>
              <th scope="col" style={{ width: "18%", textAlign: "right" }}>Against trucks on its routes</th>
              <th scope="col" style={{ width: "20%" }}>Trips measured</th>
              <th scope="col" style={{ width: "16%" }}>Last trip</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const t = byId.get(r.truckId);
              const f = truckFactor(r);
              const high = f !== null && f - 1 > HIGH_USE;
              return (
                <tr key={r.truckId}>
                  <td data-label="Truck">
                    <div className="rec-a">{t ? t.horse_reg : "A truck no longer listed"}</div>
                    <div className="rec-sub">{t?.fleet_no ? `${t.fleet_no}` : ""}{t && !t.is_active ? `${t.fleet_no ? " · " : ""}not active` : ""}</div>
                  </td>
                  <td data-label="Litres a 100 km" style={{ textAlign: "right" }}><span className="rec-num">{f !== null ? `${r.litresPer100Km} L` : "—"}</span></td>
                  <td data-label="Against trucks on its routes" style={{ textAlign: "right" }}>
                    {f !== null ? <span className={"rec-num " + (high ? "es-neg" : f < 0.9 ? "es-pos" : "")}>{pct(f, 1)}</span> : <span className="rec-sub">—</span>}
                    {high ? <div className="rec-sub es-neg">worth a look</div> : null}
                  </td>
                  <td data-label="Trips measured">
                    <span className="rec-num">{r.measuredTrips} of {r.trips}</span>
                    <div className="rec-sub">{r.measuredTrips >= MIN_TRUCK_TRIPS ? "with every fill's litres" : `${MIN_TRUCK_TRIPS - r.measuredTrips} more needed`}</div>
                  </td>
                  <td data-label="Last trip"><span className="rec-sub">{r.lastTripOn ? day(r.lastTripOn) + " " + r.lastTripOn.slice(0, 4) : "—"}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="panel-body es-foot">
        Litres a 100 km of route, the median of each truck&apos;s trips with every fill&apos;s litres logged, as trips are run (one way with a load home on a trip of its own, or there and back){fleet !== null ? `; the fleet's is ${fleet} L` : ""}. Each trip is compared with other trucks&apos; on the same route, so short hauls don&apos;t count against a truck. One well above the rest is worth a look: tyres, the engine, or fuel going missing. Picking a truck on a route prices its fuel at the truck&apos;s use. Worked out each morning.
      </div>
    </div>
  );
}

// Diesel prices, and the fleet's km per litre.
function FuelPricesDialog({ api, currencies, onClose, onChanged }: { api: Api; currencies: string[]; onClose: () => void; onChanged: () => Promise<void> }) {
  const timeZone = useCompanyTimeZone();
  const [country, setCountry] = useState("TZ");
  const [place, setPlace] = useState("Dar es Salaam");
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState("TZS");
  const [effectiveOn, setEffectiveOn] = useState(today(timeZone));
  const [note, setNote] = useState("");
  const [kmpl, setKmpl] = useState(api.kmPerLitre !== null ? String(api.kmPerLitre) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // the company's latest own price per country
  const latest = new Map<string, FuelPriceRow>();
  for (const p of api.fuelPrices) if (!latest.has(p.country)) latest.set(p.country, p);
  const officialFor = new Map(api.official.map((o) => [o.country, o]));
  // what drivers paid lately, as the estimates use it
  const paid = new Map<string, { price: number; currency: string; from: string }>();
  for (const e of api.estimates) for (const z of e.fuel.zones) {
    if ((z.priceFrom === "paid lately" || z.priceFrom === "paid earlier") && z.price !== null && !paid.has(z.currency)) paid.set(z.currency, { price: z.price, currency: z.priceCurrency!, from: z.priceFrom });
  }

  async function checkNow() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/estimates/fuel-prices/check", { method: "POST" }).catch(() => null);
    const out = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(out.error || "Couldn't check. Try again.");
      return;
    }
    const results: { source: string; outcome: string }[] = out.results ?? [];
    const fresh = results.filter((r) => r.outcome === "new").map((r) => (r.source === "ewura" ? "EWURA" : "ERB"));
    if (!results.length) toast("Checked a few minutes ago; nothing new since");
    else if (fresh.length) toast.success(`New prices from ${fresh.join(" and ")} saved; the estimates are worked out again`);
    else if (results.some((r) => r.outcome === "failed" || r.outcome === "refused")) toast.error("Something couldn't be checked: see below");
    else toast("No new notice yet");
    await onChanged();
  }
  const measured = api.estimates.find((e) => e.fuel.litresPer100Km !== null)?.fuel;

  function pickCountry(c: string) {
    setCountry(c);
    setCurrency(c === "TZ" ? "TZS" : c === "ZM" ? "ZMW" : c === "CD" ? "USD" : currency);
    setPlace(c === "TZ" ? "Dar es Salaam" : c === "ZM" ? "Lusaka" : c === "CD" ? "Lubumbashi" : "");
  }

  async function send(url: string, method: string, body?: unknown) {
    setBusy(true);
    setError(null);
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    const out = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(out.error || "Couldn't save. Try again.");
      return false;
    }
    await onChanged();
    return true;
  }

  async function addPrice(e: FormEvent) {
    e.preventDefault();
    if (await send("/api/estimates/fuel-prices", "POST", { country, place, price: Number(price), currency, effectiveOn, note })) {
      toast.success(`Diesel in ${COUNTRY_NAME[country] ?? country} saved; the estimates are worked out again`);
      setPrice("");
      setNote("");
    }
  }

  return (
    <AppDialog className="dk-dialog narrow" kicker="Estimator" title="Fuel prices" sub="Diesel prices and fuel use behind every route's estimate" busy={busy} onClose={onClose}>
      <div className="es-dlg">
        {error ? <div className="note bad" role="alert">{error}</div> : null}
        <section>
          <h3>Official prices</h3>
          <p className="hint">Checked every morning on the regulators&apos; websites: EWURA&apos;s cap prices for Tanzania, a price per town, and ERB&apos;s pump price for Zambia. A route&apos;s fuel bought in Tanzania is priced at the towns its trucks fill up in.</p>
          <ul className="es-official">
            {api.official.map((o) => {
              const c = o.lastCheck;
              const late = o.latest ? daysOld(o.latest.effectiveOn, api.today) > OFFICIAL_LATE_DAYS : true;
              const trouble = c && (c.outcome === "failed" || c.outcome === "refused");
              return (
                <li key={o.source}>
                  <div className="es-official-head">
                    <b>{COUNTRY_NAME[o.country] ?? o.country}</b>
                    <span className="es-how">{o.name}</span>
                  </div>
                  {o.latest ? (
                    <div>
                      {o.latest.referencePrice !== null ? <>{n2(o.latest.referencePrice)} {o.currency} a litre{o.source === "ewura" ? ` in ${o.reference}` : ""}</> : `${o.latest.places} prices`}
                      {" · "}from {day(o.latest.effectiveOn)}
                      {o.source === "ewura" ? ` · ${o.latest.places} town${o.latest.places === 1 ? "" : "s"}` : ""}
                      {o.previous?.referencePrice && o.latest.referencePrice !== null ? <span className="es-how"> · {pct(o.latest.referencePrice, o.previous.referencePrice)} on {day(o.previous.effectiveOn)}</span> : null}
                    </div>
                  ) : <div className="es-how">None fetched yet.</div>}
                  {c ? (
                    <div className={trouble ? "es-official-warn" : "es-how"}>
                      {c.outcome === "new" ? "New notice saved" : c.outcome === "unchanged" ? "No newer notice" : c.outcome === "refused" ? "Not saved" : "Couldn't check"}
                      {" · checked "}{new Date(c.checkedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone })}
                      {c.readBy === "claude" ? " · read by Claude" : ""}
                      {trouble && c.detail ? <>: {c.detail}</> : null}
                      {trouble && c.noticeUrl ? <> · <a href={c.noticeUrl} target="_blank" rel="noreferrer">open the notice</a></> : null}
                    </div>
                  ) : <div className="es-how">Not checked yet.</div>}
                  {late && !trouble && o.latest ? <div className="es-official-warn">No newer notice since {day(o.latest.effectiveOn)}: {o.name} may be late, or its site has changed. Enter the price below if you have it.</div> : null}
                </li>
              );
            })}
          </ul>
          {api.canEdit ? <button type="button" className="act" disabled={busy} onClick={checkNow}>{busy ? "Checking…" : "Check now"}</button> : null}
        </section>
        <section>
          <h3>Prices of your own</h3>
          <p className="hint">A price you enter for a country is used instead of the official one, until a newer official notice comes out. Without either, fuel is priced at what drivers paid at the pump in the last 60 days.</p>
          <ul className="es-prices">
            {COUNTRIES.filter(([c]) => latest.has(c) || ["TZ", "ZM", "CD"].includes(c)).map(([c, name]) => {
              const p = latest.get(c);
              const cur = c === "TZ" ? "TZS" : c === "ZM" ? "ZMW" : "USD";
              const pd = paid.get(cur);
              const o = officialFor.get(c);
              const superseded = p && o?.latest && o.latest.effectiveOn > p.effective_on;
              return (
                <li key={c}>
                  <b>{name}</b>
                  <span>{p ? <>{Number(p.price).toLocaleString("en-US")} {p.currency} a litre{p.place ? ` · ${p.place}` : ""} · from {day(p.effective_on)}{p.note ? ` · ${p.note}` : ""}{superseded ? <span className="es-how"> · the newer {o!.name} price is used</span> : null}</> : "none entered"}</span>
                  <span className="es-how">{pd ? `drivers paid ${pd.price.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${pd.currency} ${pd.from === "paid lately" ? "lately" : "earlier"}` : ""}</span>
                  {p && p.mine && api.canEdit ? <button type="button" className="act sm" disabled={busy} onClick={() => send(`/api/estimates/fuel-prices/${p.id}`, "DELETE")}>Take back</button> : <span />}
                </li>
              );
            })}
          </ul>
          {api.canEdit ? (
            <form onSubmit={addPrice} className="es-form">
              <div className="row">
                <div className="field">
                  <label htmlFor="fpCountry">Country</label>
                  <select id="fpCountry" value={country} onChange={(e) => pickCountry(e.target.value)}>{COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>
                </div>
                <div className="field">
                  <label htmlFor="fpPlace">Town (optional)</label>
                  <input id="fpPlace" type="text" value={place} onChange={(e) => setPlace(e.target.value)} />
                </div>
              </div>
              <div className="row">
                <div className="field">
                  <label htmlFor="fpPrice">Diesel, a litre</label>
                  <input id="fpPrice" type="number" step="0.0001" min="0" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="fpCur">Currency</label>
                  <select id="fpCur" value={currency} onChange={(e) => setCurrency(e.target.value)}>{currencies.map((c) => <option key={c}>{c}</option>)}</select>
                </div>
                <div className="field">
                  <label htmlFor="fpDate">Applies from</label>
                  <input id="fpDate" type="date" max={api.today} value={effectiveOn} onChange={(e) => setEffectiveOn(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="fpNote">Note (optional)</label>
                <input id="fpNote" type="text" placeholder="e.g. our supplier's price" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <button type="submit" className="primary" disabled={busy || !(Number(price) > 0)}>{busy ? "Saving…" : "Save the price"}</button>
            </form>
          ) : <p className="hint">Only an owner, admin or finance can enter prices.</p>}
        </section>
        <section>
          <h3>Fuel use</h3>
          <p className="hint">
            {measured?.litresPer100Km
              ? `Measured: ${measured.litresPer100Km} L a 100 km of route, as trips are run, from ${measured.measuredFromTrips} trips with every fill's litres logged. A route with two such trips of its own uses those.`
              : "Not measured yet: it takes three trips with every fill's litres logged. Until then, the figure below is used for a trip there and back."}
          </p>
          {api.canEdit ? (
            <form className="es-form es-kmpl" onSubmit={async (e) => { e.preventDefault(); if (await send("/api/estimates/settings", "PATCH", { kmPerLitre: kmpl === "" ? null : Number(kmpl) })) toast.success("Saved; the estimates are worked out again"); }}>
              <div className="field">
                <label htmlFor="fpKmpl">The fleet&apos;s km per litre, there and back</label>
                <input id="fpKmpl" type="number" step="0.01" min="0.5" max="10" inputMode="decimal" placeholder="e.g. 2.8" value={kmpl} onChange={(e) => setKmpl(e.target.value)} />
                <div className="hint">Used only where trips haven&apos;t measured it.</div>
              </div>
              <button type="submit" className="act" disabled={busy}>Save</button>
            </form>
          ) : null}
        </section>
      </div>
    </AppDialog>
  );
}

function EstimatePrintSheet({
  route,
  customer,
  est,
  cost,
  full,
  revenue,
  margin,
  lang,
  onDone,
}: {
  route: Route;
  customer: Customer | null;
  est: SavedEstimate;
  cost: ReturnType<typeof shownCost>;
  full: boolean;
  revenue: number | null;
  margin: number | null;
  lang: PrintLang;
  onDone: () => void;
}) {
  const timeZone = useCompanyTimeZone();
  useEffect(() => {
    const handler = () => onDone();
    window.addEventListener("afterprint", handler);
    return () => window.removeEventListener("afterprint", handler);
  }, [onDone]);

  const lineLabel = (l: EstimateLine) => {
    if (l.category === "border") return `${t(lang, "at_border")} ${l.label.replace(/^At /, "")}`;
    const name = catLabel(lang, l.category);
    return l.label.endsWith(", other places") ? `${name}, ${t(lang, "other_places")}` : name;
  };

  return createPortal(
    <div id="sheet">
      <div className="ih">
        <Letterhead />
        <div className="im">
          <div className="big">{t(lang, "cost_estimate")}</div>
          {route.name}<br />{t(lang, "printed")} {printDate(lang, today(timeZone))}
        </div>
      </div>
      <div className="parties">
        <div>
          <h4>{t(lang, "route")}</h4>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{route.name}</div>
          <div style={{ fontSize: 12, color: "#333" }}>
            {route.origin} → {route.destination}<br />
            {route.distance_km ? <>{route.distance_km} km<br /></> : null}
            {route.borders?.length ? <>{t(lang, "via")} {route.borders.join(" → ")}</> : null}
          </div>
        </div>
        {customer ? (
          <div style={{ textAlign: "right" }}>
            <h4>{t(lang, "customer")}</h4>
            <div style={{ fontSize: 13 }}>{customer.name}</div>
          </div>
        ) : null}
      </div>
      <table>
        <thead><tr><th>{t(lang, "cost_category")}</th><th className="num">{t(lang, "amount")}</th></tr></thead>
        <tbody>
          {est.lines.map((l) => (
            <tr key={l.key}>
              <td>{lineLabel(l)}</td>
              <td className="num">{m2(l.key === "fuel" && cost?.fuelAdj ? l.usd + cost.fuelAdj : l.usd)}</td>
            </tr>
          ))}
          {full && est.owning ? (
            <tr>
              <td>{t(lang, "owning_costs_days")} {est.owning.days}</td>
              <td className="num">{m2(est.owning.usd)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <div className="totals">
        {full && est.owning ? <div><span>{t(lang, "trip_costs")}</span><span>{m2(cost?.trip ?? est.totalUsd)}</span></div> : null}
        <div className="due"><span>{t(lang, full && est.owning ? "estimated_full_cost" : "estimated_total_cost")}</span><span>{m2(cost?.total ?? est.totalUsd)}</span></div>
        {cost && cost.low !== null && cost.high !== null && !(full && est.owning) ? <div><span>{t(lang, "typical_range")}</span><span>{m0(cost.low)}–{m0(cost.high).replace("USD ", "")}</span></div> : null}
        {revenue !== null ? <div><span>{t(lang, "estimated_revenue")}</span><span>{m2(revenue)}</span></div> : null}
        {margin !== null ? <div><span>{t(lang, "estimated_margin")}</span><span>{m2(margin)}</span></div> : null}
      </div>
      <div className="terms">{t(lang, "estimate_disclaimer")}</div>
    </div>,
    document.body,
  );
}
