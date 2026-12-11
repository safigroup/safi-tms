"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { n2, today } from "@/lib/format";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { printDate, type PrintLang } from "@/lib/print/translations";
import { checkText } from "@/lib/reports/detail";
import { customerWords, routeWords, truckWords } from "@/lib/reports/compareWords";
import type { Line } from "@/lib/reports/summary";
import { SummaryPage, WORDS, acct0, acct2, fitSummaryPages, footerCss, pctText, periodLabel, truckLabel, whole } from "./print-sheet";
import type { CompareCustomer, CompareReport, CompareRoute, CompareTruck, TruckReport } from "@/lib/types";
import type { CompareView } from "./compare-views";

// The side-by-side views printed, each one landscape page (more for a long
// list) under the same sentences as the screen:
//   trucks     the fleet report: every truck, its plate and current
//              trailer, and the fleet's total. The fleet pack adds each
//              truck's summary page after it (the same page its own report
//              prints). Both show every truck, so they're for the company,
//              not for someone who owns one of them.
//   routes     every route, with its two ends
//   customers  every customer, and where their money stands
export type FleetDepth = "fleet" | "pack";
// `reports` are the pack's pages; none for the fleet report on its own.
export type FleetPrint = { compare: CompareReport; reports: TruckReport[] };

// A truck with nothing in the period has no page in the pack.
export const hasActivity = (r: CompareTruck) => r.trips > 0 || r.owningCosts > 0;

const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const pct = (part: number, of: number) => (of > 0 ? Math.round((part / of) * 100) : null);
const minus = (n: number) => String(n).replace("-", "−");

// "Earned" and the like are the truck report's words (print-sheet.tsx).
const FLEET = {
  en: {
    title: "Fleet report",
    owning: "Owning costs",
    trucks: (n: number) => `${n} ${n === 1 ? "truck" : "trucks"}`,
    ofEarned: "of earned",
    profitBy: "Profit by truck",
    all: "Every truck",
    byProfit: "most profit first",
    inactive: "out of service",
    col: { truck: "Truck", plate: "Plate", trailer: "Current trailer", trips: "Trips", km: "Km", earned: "Earned", trip: "Trip costs", own: "Owning costs", profit: "Profit", perKm: "Profit a km", days: "Days with a load", collected: "Collected", overdue: "Overdue" },
    of: (a: number, b: number) => `${a} of ${b}`,
    total: "Total",
    basis: "Profit is earned less trip and owning costs; buying a truck isn't counted. Km: each route one way, twice when the trip logged an empty return. A dash under km means a route has no distance set.",
    noPage: (names: string) => `No page for ${names}: nothing recorded in this period.`,
  },
  fr: {
    title: "Rapport de la flotte",
    owning: "Coûts des camions",
    trucks: (n: number) => `${n} ${n <= 1 ? "camion" : "camions"}`,
    ofEarned: "des recettes",
    profitBy: "Bénéfice par camion",
    all: "Tous les camions",
    byProfit: "du plus au moins rentable",
    inactive: "hors service",
    col: { truck: "Camion", plate: "Immatr.", trailer: "Remorque actuelle", trips: "Voyages", km: "Km", earned: "Recettes", trip: "Coûts voyages", own: "Coûts camion", profit: "Bénéfice", perKm: "Bénéfice/km", days: "Jours chargés", collected: "Encaissé", overdue: "En retard" },
    of: (a: number, b: number) => `${a} sur ${b}`,
    total: "Total",
    basis: "Bénéfice : recettes moins coûts des voyages et des camions ; l'achat d'un camion n'est pas compté. Km : chaque itinéraire dans un sens, deux fois si le voyage a un retour à vide. Un tiret sous km : un itinéraire sans distance.",
    noPage: (names: string) => `Pas de page pour ${names} : rien d'enregistré sur cette période.`,
  },
};

const TITLE: Record<CompareView, Record<PrintLang, string>> = {
  trucks: { en: "Fleet report", fr: "Rapport de la flotte" },
  routes: { en: "Routes report", fr: "Rapport des itinéraires" },
  customers: { en: "Customers report", fr: "Rapport des clients" },
};

export function CompareReportSheet({ view, print, lang, onDone }: { view: CompareView; print: FleetPrint; lang: PrintLang; onDone: () => void }) {
  const timeZone = useCompanyTimeZone();
  const company = useCompany();
  const sheetRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (sheetRef.current) fitSummaryPages(sheetRef.current);
  }, [print, lang]);
  useEffect(() => {
    const handler = () => onDone();
    window.addEventListener("afterprint", handler);
    return () => window.removeEventListener("afterprint", handler);
  }, [onDone]);

  const W = WORDS[lang];
  const todayIso = today(timeZone);
  const { compare: c, reports } = print;
  const period = periodLabel(W, lang, c, todayIso);
  const title = TITLE[view][lang];
  // Named pages: the table lies on its side; each truck's page in the pack
  // stands up and carries its own name in the footer.
  const css = [
    footerCss(W, [company.name, title, period].filter(Boolean).join(" · "), "wide", "A4 landscape; margin: 12mm 14mm 14mm"),
    ...reports.map((r, i) => footerCss(W, truckLabel(W, company.name, r, periodLabel(W, lang, r, todayIso)), `truck${i}`, "A4 portrait")),
  ].join("\n");
  const head = { title, period, todayIso, lang };

  return createPortal(
    <div id="sheet" className="rp" lang={lang} ref={sheetRef} style={{ page: "wide" }}>
      <style>{css}</style>
      {view === "trucks" ? <FleetPage c={c} head={head} pack={reports.length > 0} /> : view === "routes" ? <RoutesPage c={c} head={head} /> : <CustomersPage c={c} head={head} />}
      {reports.map((r, i) => <SummaryPage key={r.truck.id} report={r} lang={lang} todayIso={todayIso} page={`truck${i}`} />)}
    </div>,
    document.body,
  );
}

type Head = { title: string; period: string; todayIso: string; lang: PrintLang };
type Fig = { k: string; v: string; n: string; neg?: boolean };

// The top of a landscape page: the letterhead and what this is, the key
// figures, then the sentences (with what makes them incomplete) beside bars.
function PageTop({ head, figs, lines, caveats, bars }: { head: Head; figs: Fig[]; lines: Line[]; caveats: string[]; bars: ReactNode }) {
  const W = WORDS[head.lang];
  return (
    <>
      <div className="ih">
        <Letterhead />
        <div className="im">
          <div className="big">{head.title}</div>
          {head.period}<br />
          {W.printed(printDate(head.lang, head.todayIso))}<br />
          {W.inUsd}
        </div>
      </div>
      <div className="rp-figs fl-figs" style={{ gridTemplateColumns: `repeat(${figs.length}, 1fr)` }}>
        {figs.map((f) => (
          <div key={f.k}>
            <span className="k">{f.k}</span>
            <span className={"v" + (f.neg ? " neg" : "")}>{f.v}</span>
            <span className="n">{f.n}</span>
          </div>
        ))}
      </div>
      <div className="fl-cols">
        <div className="rp-block">
          <h3 className="rp-h">{W.inShort}</h3>
          <ul className="rp-short">
            {lines.map((l) => <li key={l.key} className={l.tone}><b>{l.lead}</b> {l.text}</li>)}
          </ul>
          {caveats.map((x) => <p key={x} className="rp-hint rp-caveat">{x}</p>)}
        </div>
        {bars}
      </div>
    </>
  );
}

// What the figures leave out: invoices with no rate on file, and driver
// salaries for a role that doesn't see them.
const ratesCaveat = (c: CompareReport, lang: PrintLang) => [
  ...(c.paymentRatesMissing.length ? [WORDS[lang].ratesMissing(c.paymentRatesMissing.join(", "))] : []),
  ...(c.salariesHidden ? [WORDS[lang].salariesHidden] : []),
];

function FleetPage({ c, head, pack }: { c: CompareReport; head: Head; pack: boolean }) {
  const { lang } = head;
  const W = WORDS[lang];
  const F = FLEET[lang];
  const rows = [...c.trucks].sort((a, b) => b.profit - a.profit);
  const t = {
    trips: sum(rows, (r) => r.trips),
    km: sum(rows, (r) => r.km),
    earned: sum(rows, (r) => r.revenue),
    trip: sum(rows, (r) => r.tripCosts),
    own: sum(rows, (r) => r.owningCosts),
    profit: sum(rows, (r) => r.profit),
    collected: sum(rows, (r) => r.collected),
    overdue: sum(rows, (r) => r.overdue),
  };
  const kmKnown = rows.every((r) => r.kmKnown);
  const loss = t.profit <= -0.5;
  const share = (part: number) => {
    const p = pct(part, t.earned);
    return p === null ? "" : `${pctText(lang, p)} ${F.ofEarned}`;
  };
  const figs: Fig[] = [
    { k: W.earned, v: whole(t.earned), n: `${W.trips(t.trips)} · ${F.trucks(rows.length)}` },
    { k: W.tripCosts, v: whole(t.trip), n: share(t.trip) },
    { k: F.owning, v: whole(t.own), n: share(t.own) },
    { k: loss ? W.loss : W.profit, v: acct0(t.profit), n: t.earned <= 0 ? W.nothingEarned : loss ? W.spentPer(n2((t.trip + t.own) / t.earned)) : W.kept(Math.round((t.profit / t.earned) * 100)), neg: loss },
    { k: W.collected, v: t.earned > 0 ? whole(t.collected) : "—", n: t.earned > 0 ? [share(t.collected), t.overdue >= 0.5 ? W.overdue(whole(t.overdue)) : null].filter(Boolean).join(" · ") : W.nothingEarned },
  ];
  // The same cautions a truck's own summary carries, for the whole fleet.
  const counts = { no_costs: sum(rows, (r) => r.noCosts), no_revenue: sum(rows, (r) => r.noRevenue), running: sum(rows, (r) => r.running) };
  const caveats = [
    ...(["no_costs", "no_revenue", "running"] as const).filter((k) => counts[k] > 0).map((k) => checkText(k, counts[k], lang)),
    ...ratesCaveat(c, lang),
  ];
  const left = rows.filter((r) => !hasActivity(r)).map((r) => r.truck.fleet_no);

  return (
    <section className="fl">
      <PageTop
        head={head}
        figs={figs}
        lines={truckWords(c, { lang, print: true })}
        caveats={caveats}
        bars={<Bars title={F.profitBy} rows={rows.filter(hasActivity).map((r) => ({ key: r.truck.id, label: r.truck.fleet_no, value: r.profit }))} lang={lang} />}
      />

      <div className="fl-table">
        <h2 className="rp-title">{F.all} <span>{F.byProfit}</span></h2>
        <table className="rp-table">
          <thead>
            <tr>
              <th>{F.col.truck}</th>
              <th>{F.col.plate}</th>
              <th>{F.col.trailer}</th>
              <th className="num">{F.col.trips}</th>
              <th className="num">{F.col.km}</th>
              <th className="num">{F.col.earned}</th>
              <th className="num">{F.col.trip}</th>
              <th className="num">{F.col.own}</th>
              <th className="num">{F.col.profit}</th>
              <th className="num">{F.col.perKm}</th>
              <th className="num">{F.col.days}</th>
              <th className="num">{F.col.collected}</th>
              <th className="num">{F.col.overdue}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const kept = pct(r.profit, r.revenue);
              const paid = pct(r.collected, r.revenue);
              return (
                <tr key={r.truck.id}>
                  <td className="nowrap"><b>{r.truck.fleet_no}</b>{r.truck.is_active ? null : <span className="sub">{F.inactive}</span>}</td>
                  <td className="nowrap">{r.truck.horse_reg || "—"}</td>
                  <td>{r.truck.trailer_reg || "—"}</td>
                  <td className="num">{r.trips}</td>
                  <td className="num">{r.kmKnown ? whole(r.km) : "—"}</td>
                  <td className="num">{whole(r.revenue)}</td>
                  <td className="num">{whole(r.tripCosts)}</td>
                  <td className="num">{whole(r.owningCosts)}</td>
                  <td className={"num" + (r.profit <= -0.5 ? " neg" : "")}>{acct0(r.profit)}{kept === null ? null : <span className="sub">{pctText(lang, minus(kept))}</span>}</td>
                  <td className={"num" + (r.profit <= -0.5 ? " neg" : "")}>{r.kmKnown && r.km > 0 ? acct2(r.profit / r.km) : "—"}</td>
                  <td className="num">{r.days ? <>{pctText(lang, Math.round(((r.daysOnTrip ?? 0) / r.days) * 100))}<span className="sub">{F.of(r.daysOnTrip ?? 0, r.days)}</span></> : "—"}</td>
                  <td className="num">{paid === null ? "—" : <>{whole(r.collected)}<span className="sub">{pctText(lang, paid)}</span></>}</td>
                  <td className={"num" + (r.overdue >= 0.5 ? " neg" : "")}>{r.overdue >= 0.5 ? whole(r.overdue) : "—"}</td>
                </tr>
              );
            })}
            <tr className="total">
              <td colSpan={3}>{F.total} · {F.trucks(rows.length)}</td>
              <td className="num">{t.trips}</td>
              <td className="num">{kmKnown ? whole(t.km) : "—"}</td>
              <td className="num">{whole(t.earned)}</td>
              <td className="num">{whole(t.trip)}</td>
              <td className="num">{whole(t.own)}</td>
              <td className={"num" + (loss ? " neg" : "")}>{acct0(t.profit)}{t.earned > 0 ? <span className="sub">{pctText(lang, minus(pct(t.profit, t.earned)!))}</span> : null}</td>
              <td className={"num" + (loss ? " neg" : "")}>{kmKnown && t.km > 0 ? acct2(t.profit / t.km) : "—"}</td>
              <td />
              <td className="num">{t.earned > 0 ? <>{whole(t.collected)}<span className="sub">{pctText(lang, pct(t.collected, t.earned)!)}</span></> : "—"}</td>
              <td className={"num" + (t.overdue >= 0.5 ? " neg" : "")}>{t.overdue >= 0.5 ? whole(t.overdue) : "—"}</td>
            </tr>
          </tbody>
        </table>
        <p className="rp-hint">{F.basis}{pack && left.length ? ` ${F.noPage(left.join(", "))}` : ""}</p>
      </div>
    </section>
  );
}

// One bar a row on a shared scale, a loss in red and parentheses. Over ten
// rows it shows the first six and last four (ranked lists) or the first ten
// (`top`); the table has everyone.
function Bars({ title, rows, lang, top = false }: { title: string; rows: { key: string; label: string; value: number }[]; lang: PrintLang; top?: boolean }) {
  if (!rows.length) return <div />;
  const many = rows.length > 10;
  const shown = !many ? rows : top ? rows.slice(0, 10) : [...rows.slice(0, 6), ...rows.slice(-4)];
  const max = Math.max(...shown.map((r) => Math.abs(r.value))) || 1;
  const fr = lang === "fr";
  const heading = !many ? title : top ? (fr ? `${title} : les 10 premiers` : `${title}: the top 10`) : fr ? `${title} : les 6 premiers et les 4 derniers` : `${title}: the top 6 and bottom 4`;
  return (
    <div className="rp-block">
      <h3 className="rp-h">{heading}</h3>
      <ul className="fl-bars">
        {shown.map((r, i) => (
          <li key={r.key} className={many && !top && i === 6 ? "gap" : undefined}>
            <span className="fl-name">{r.label}</span>
            <span className="fl-track">{Math.abs(r.value) >= 0.5 ? <i className={r.value < 0 ? "loss" : undefined} style={{ width: `${(Math.abs(r.value) / max) * 100}%` }} /> : null}</span>
            <span className={"fl-v" + (r.value <= -0.5 ? " neg" : "")}>{acct0(r.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const ROUTES = {
  en: {
    routes: (n: number) => `${n} ${n === 1 ? "route" : "routes"}`,
    leftFig: "Left after trip costs",
    lateFig: "Late trips",
    lateNote: "against each route's target",
    leftBy: "Left over per trip",
    all: "Every route",
    order: "most left over first",
    col: { route: "Route", from: "From", to: "To", km: "Km one way", trips: "Trips", trucks: "Trucks", earned: "Earned", trip: "Trip costs", left: "Left over", each: "A trip", days: "Days a trip", late: "Late", collected: "Collected" },
    target: (n: number) => `target ${n}`,
    basis: "Left over is earned less trip costs; owning costs belong to trucks, so they're in the fleet report. Days a trip: loading to delivery, over the delivered trips. Late: against the route's target.",
  },
  fr: {
    routes: (n: number) => `${n} ${n <= 1 ? "itinéraire" : "itinéraires"}`,
    leftFig: "Reste après coûts des voyages",
    lateFig: "Voyages en retard",
    lateNote: "par rapport à l'objectif de chaque itinéraire",
    leftBy: "Reste par voyage",
    all: "Tous les itinéraires",
    order: "du plus au moins rentable",
    col: { route: "Itinéraire", from: "Départ", to: "Arrivée", km: "Km (aller)", trips: "Voyages", trucks: "Camions", earned: "Recettes", trip: "Coûts voyages", left: "Reste", each: "Par voyage", days: "Jours/voyage", late: "En retard", collected: "Encaissé" },
    target: (n: number) => `objectif ${n}`,
    basis: "Reste : recettes moins coûts des voyages ; les coûts des camions sont dans le rapport de la flotte. Jours par voyage : du chargement à la livraison, sur les voyages livrés. En retard : par rapport à l'objectif de l'itinéraire.",
  },
};

function RoutesPage({ c, head }: { c: CompareReport; head: Head }) {
  const { lang } = head;
  const W = WORDS[lang];
  const F = FLEET[lang];
  const R = ROUTES[lang];
  const left = (r: CompareRoute) => r.revenue - r.tripCosts;
  const rows = c.routes.filter((r) => r.trips > 0).sort((a, b) => left(b) - left(a));
  const t = { trips: sum(rows, (r) => r.trips), earned: sum(rows, (r) => r.revenue), trip: sum(rows, (r) => r.tripCosts), collected: sum(rows, (r) => r.collected), late: sum(rows, (r) => r.late) };
  const tLeft = t.earned - t.trip;
  const share = (part: number) => {
    const p = pct(part, t.earned);
    return p === null ? "" : `${pctText(lang, minus(p))} ${F.ofEarned}`;
  };
  const figs: Fig[] = [
    { k: W.earned, v: whole(t.earned), n: `${W.trips(t.trips)} · ${R.routes(rows.length)}` },
    { k: W.tripCosts, v: whole(t.trip), n: share(t.trip) },
    { k: R.leftFig, v: acct0(tLeft), n: share(tLeft), neg: tLeft <= -0.5 },
    { k: R.lateFig, v: F.of(t.late, t.trips), n: R.lateNote },
  ];
  const perTrip = [...rows].sort((a, b) => left(b) / b.trips - left(a) / a.trips);
  return (
    <section className="fl">
      <PageTop
        head={head}
        figs={figs}
        lines={routeWords(c, { lang, print: true })}
        caveats={ratesCaveat(c, lang)}
        bars={<Bars title={R.leftBy} rows={perTrip.map((r) => ({ key: r.id, label: r.name, value: left(r) / r.trips }))} lang={lang} />}
      />
      <div className="fl-table">
        <h2 className="rp-title">{R.all} <span>{R.order}</span></h2>
        <table className="rp-table">
          <thead>
            <tr>
              <th>{R.col.route}</th>
              <th>{R.col.from}</th>
              <th>{R.col.to}</th>
              <th className="num">{R.col.km}</th>
              <th className="num">{R.col.trips}</th>
              <th className="num">{R.col.trucks}</th>
              <th className="num">{R.col.earned}</th>
              <th className="num">{R.col.trip}</th>
              <th className="num">{R.col.left}</th>
              <th className="num">{R.col.each}</th>
              <th className="num">{R.col.days}</th>
              <th className="num">{R.col.late}</th>
              <th className="num">{R.col.collected}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const l = left(r);
              const kept = pct(l, r.revenue);
              const paid = pct(r.collected, r.revenue);
              return (
                <tr key={r.id}>
                  <td><b>{r.name}</b></td>
                  <td>{r.origin || "—"}</td>
                  <td>{r.destination || "—"}</td>
                  <td className="num">{r.km ? whole(r.km) : "—"}</td>
                  <td className="num">{r.trips}</td>
                  <td className="num">{r.trucks}</td>
                  <td className="num">{whole(r.revenue)}</td>
                  <td className="num">{whole(r.tripCosts)}</td>
                  <td className={"num" + (l <= -0.5 ? " neg" : "")}>{acct0(l)}{kept === null ? null : <span className="sub">{pctText(lang, minus(kept))}</span>}</td>
                  <td className={"num" + (l <= -0.5 ? " neg" : "")}>{acct0(l / r.trips)}</td>
                  <td className="num">{r.avgDays === null ? "—" : r.avgDays.toFixed(1)}{r.targetDays ? <span className="sub">{R.target(r.targetDays)}</span> : null}</td>
                  <td className={"num" + (r.late ? " neg" : "")}>{F.of(r.late, r.trips)}</td>
                  <td className="num">{paid === null ? "—" : <>{whole(r.collected)}<span className="sub">{pctText(lang, paid)}</span></>}</td>
                </tr>
              );
            })}
            <tr className="total">
              <td colSpan={4}>{F.total} · {R.routes(rows.length)}</td>
              <td className="num">{t.trips}</td>
              <td />
              <td className="num">{whole(t.earned)}</td>
              <td className="num">{whole(t.trip)}</td>
              <td className={"num" + (tLeft <= -0.5 ? " neg" : "")}>{acct0(tLeft)}{t.earned > 0 ? <span className="sub">{pctText(lang, minus(pct(tLeft, t.earned)!))}</span> : null}</td>
              <td className={"num" + (tLeft <= -0.5 ? " neg" : "")}>{t.trips ? acct0(tLeft / t.trips) : "—"}</td>
              <td />
              <td className="num">{F.of(t.late, t.trips)}</td>
              <td className="num">{t.earned > 0 ? <>{whole(t.collected)}<span className="sub">{pctText(lang, pct(t.collected, t.earned)!)}</span></> : "—"}</td>
            </tr>
          </tbody>
        </table>
        <p className="rp-hint">{R.basis}</p>
      </div>
    </section>
  );
}

const CUSTOMERS = {
  en: {
    customers: (n: number) => `${n} ${n === 1 ? "customer" : "customers"}`,
    invoiced: "Invoiced",
    overdue: "Overdue",
    pastDue: "past its due date",
    nothingOverdue: "nothing overdue",
    revBy: "Revenue by customer",
    all: "Every customer",
    order: "most revenue first",
    ofAll: (p: string) => `${p} of all`,
    col: { customer: "Customer", trips: "Trips", earned: "Earned", trip: "Trip costs", left: "Left over", notInv: "Not invoiced", inv: "Invoiced", collected: "Collected", unpaid: "Unpaid", overdue: "Overdue" },
    basis: "Only the trips loaded in this period: what they earned, how much has been invoiced and paid so far, and what's past its due date. Unpaid is invoiced and not paid yet, overdue or not.",
  },
  fr: {
    customers: (n: number) => `${n} ${n <= 1 ? "client" : "clients"}`,
    invoiced: "Facturé",
    overdue: "En retard",
    pastDue: "échéance dépassée",
    nothingOverdue: "rien en retard",
    revBy: "Recettes par client",
    all: "Tous les clients",
    order: "par recettes décroissantes",
    ofAll: (p: string) => `${p} du total`,
    col: { customer: "Client", trips: "Voyages", earned: "Recettes", trip: "Coûts voyages", left: "Reste", notInv: "Non facturé", inv: "Facturé", collected: "Encaissé", unpaid: "Impayé", overdue: "En retard" },
    basis: "Seuls les voyages chargés sur la période : ce qu'ils ont rapporté, ce qui a été facturé et payé à ce jour, et ce qui a dépassé son échéance. Impayé : facturé et pas encore payé, en retard ou non.",
  },
};

function CustomersPage({ c, head }: { c: CompareReport; head: Head }) {
  const { lang } = head;
  const W = WORDS[lang];
  const F = FLEET[lang];
  const C = CUSTOMERS[lang];
  const rows = c.customers.filter((r) => r.trips > 0).sort((a, b) => b.revenue - a.revenue);
  const left = (r: CompareCustomer) => r.revenue - r.tripCosts;
  const notInvoiced = (r: CompareCustomer) => Math.max(0, r.revenue - r.invoiced);
  const unpaid = (r: CompareCustomer) => Math.max(0, r.invoiced - r.collected);
  const t = {
    trips: sum(rows, (r) => r.trips),
    earned: sum(rows, (r) => r.revenue),
    trip: sum(rows, (r) => r.tripCosts),
    notInv: sum(rows, notInvoiced),
    inv: sum(rows, (r) => r.invoiced),
    collected: sum(rows, (r) => r.collected),
    unpaid: sum(rows, unpaid),
    overdue: sum(rows, (r) => r.overdue),
  };
  const share = (part: number) => {
    const p = pct(part, t.earned);
    return p === null ? "" : `${pctText(lang, p)} ${F.ofEarned}`;
  };
  const figs: Fig[] = [
    { k: W.earned, v: whole(t.earned), n: `${W.trips(t.trips)} · ${C.customers(rows.length)}` },
    { k: C.invoiced, v: whole(t.inv), n: share(t.inv) },
    { k: W.collected, v: whole(t.collected), n: share(t.collected) },
    { k: C.overdue, v: whole(t.overdue), n: t.overdue >= 0.5 ? C.pastDue : C.nothingOverdue, neg: t.overdue >= 0.5 },
  ];
  const money = (n: number, neg = false) => <td className={"num" + (neg && n >= 0.5 ? " neg" : "")}>{n >= 0.5 ? whole(n) : "—"}</td>;
  return (
    <section className="fl">
      <PageTop
        head={head}
        figs={figs}
        lines={customerWords(c, { lang, print: true })}
        caveats={ratesCaveat(c, lang)}
        bars={<Bars title={C.revBy} rows={rows.map((r) => ({ key: r.id, label: r.name, value: r.revenue }))} lang={lang} top />}
      />
      <div className="fl-table">
        <h2 className="rp-title">{C.all} <span>{C.order}</span></h2>
        <table className="rp-table">
          <thead>
            <tr>
              <th>{C.col.customer}</th>
              <th className="num">{C.col.trips}</th>
              <th className="num">{C.col.earned}</th>
              <th className="num">{C.col.trip}</th>
              <th className="num">{C.col.left}</th>
              <th className="num">{C.col.notInv}</th>
              <th className="num">{C.col.inv}</th>
              <th className="num">{C.col.collected}</th>
              <th className="num">{C.col.unpaid}</th>
              <th className="num">{C.col.overdue}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const l = left(r);
              const kept = pct(l, r.revenue);
              const ofAll = pct(r.revenue, t.earned);
              const paid = pct(r.collected, r.revenue);
              return (
                <tr key={r.id}>
                  <td><b>{r.name}</b></td>
                  <td className="num">{r.trips}</td>
                  <td className="num">{whole(r.revenue)}{ofAll === null ? null : <span className="sub">{C.ofAll(pctText(lang, ofAll))}</span>}</td>
                  <td className="num">{whole(r.tripCosts)}</td>
                  <td className={"num" + (l <= -0.5 ? " neg" : "")}>{acct0(l)}{kept === null ? null : <span className="sub">{pctText(lang, minus(kept))}</span>}</td>
                  {money(notInvoiced(r))}
                  <td className="num">{whole(r.invoiced)}</td>
                  <td className="num">{whole(r.collected)}{paid === null ? null : <span className="sub">{pctText(lang, paid)}</span>}</td>
                  {money(unpaid(r))}
                  {money(r.overdue, true)}
                </tr>
              );
            })}
            <tr className="total">
              <td>{F.total} · {C.customers(rows.length)}</td>
              <td className="num">{t.trips}</td>
              <td className="num">{whole(t.earned)}</td>
              <td className="num">{whole(t.trip)}</td>
              <td className={"num" + (t.earned - t.trip <= -0.5 ? " neg" : "")}>{acct0(t.earned - t.trip)}</td>
              {money(t.notInv)}
              <td className="num">{whole(t.inv)}</td>
              <td className="num">{whole(t.collected)}{t.earned > 0 ? <span className="sub">{pctText(lang, pct(t.collected, t.earned)!)}</span> : null}</td>
              {money(t.unpaid)}
              {money(t.overdue, true)}
            </tr>
          </tbody>
        </table>
        <p className="rp-hint">{C.basis}</p>
      </div>
    </section>
  );
}
