"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { n2, today } from "@/lib/format";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { printDate, type PrintLang } from "@/lib/print/translations";
import { checkText } from "@/lib/reports/detail";
import { truckWords } from "@/lib/reports/compareWords";
import { SummaryPage, WORDS, acct0, acct2, fitSummaryPages, footerCss, pctText, periodLabel, truckLabel, whole } from "./print-sheet";
import type { CompareReport, CompareTruck, TruckReport } from "@/lib/types";

// The printed fleet report, from Reports -> All trucks: one landscape table
// with every truck, its plate and current trailer, and the fleet's total.
// The fleet pack adds each truck's summary page after it (the same page its
// own report prints). Both show every truck, so they're for the company,
// not for someone who owns one of them.
export type FleetDepth = "fleet" | "pack";
// `reports` are the pack's pages; none for the fleet report on its own.
export type FleetPrint = { compare: CompareReport; reports: TruckReport[] };

// A truck with nothing in the period has no page in the pack.
export const hasActivity = (r: CompareTruck) => r.trips > 0 || r.owningCosts > 0;

const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const pct = (part: number, of: number) => (of > 0 ? Math.round((part / of) * 100) : null);
const minus = (n: number) => String(n).replace("-", "−");

const FLEET = {
  en: {
    title: "Fleet report",
    owning: "Owning costs",
    trucks: (n: number) => `${n} ${n === 1 ? "truck" : "trucks"}`,
    ofEarned: "of earned",
    profitBy: "Profit by truck",
    bestWorst: (a: number, b: number) => `Profit by truck: the top ${a} and bottom ${b}`,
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
    bestWorst: (a: number, b: number) => `Bénéfice par camion : les ${a} premiers et les ${b} derniers`,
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

export function FleetReportSheet({ print, lang, onDone }: { print: FleetPrint; lang: PrintLang; onDone: () => void }) {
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
  const F = FLEET[lang];
  const todayIso = today(timeZone);
  const { compare: c, reports } = print;
  const period = periodLabel(W, lang, c, todayIso);
  // Named pages: the fleet's lies on its side, each truck's stands up and
  // carries its own name in the footer.
  const css = [
    footerCss(W, [company.name, F.title, period].filter(Boolean).join(" · "), "fleet", "A4 landscape; margin: 12mm 14mm 14mm"),
    ...reports.map((r, i) => footerCss(W, truckLabel(W, company.name, r, periodLabel(W, lang, r, todayIso)), `truck${i}`, "A4 portrait")),
  ].join("\n");

  return createPortal(
    <div id="sheet" className="rp" lang={lang} ref={sheetRef} style={{ page: "fleet" }}>
      <style>{css}</style>
      <FleetPage c={c} lang={lang} todayIso={todayIso} period={period} pack={reports.length > 0} />
      {reports.map((r, i) => <SummaryPage key={r.truck.id} report={r} lang={lang} todayIso={todayIso} page={`truck${i}`} />)}
    </div>,
    document.body,
  );
}

function FleetPage({ c, lang, todayIso, period, pack }: { c: CompareReport; lang: PrintLang; todayIso: string; period: string; pack: boolean }) {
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
  const figs: { k: string; v: string; n: string; neg?: boolean }[] = [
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
    ...(c.paymentRatesMissing.length ? [W.ratesMissing(c.paymentRatesMissing.join(", "))] : []),
  ];
  const left = rows.filter((r) => !hasActivity(r)).map((r) => r.truck.fleet_no);

  return (
    <section className="fl" style={{ page: "fleet" }}>
      <div className="ih">
        <Letterhead />
        <div className="im">
          <div className="big">{F.title}</div>
          {period}<br />
          {W.printed(printDate(lang, todayIso))}<br />
          {W.inUsd}
        </div>
      </div>
      <div className="rp-figs fl-figs">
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
            {truckWords(c, { lang, print: true }).map((l) => (
              <li key={l.key} className={l.tone}><b>{l.lead}</b> {l.text}</li>
            ))}
          </ul>
          {caveats.map((x) => <p key={x} className="rp-hint rp-caveat">{x}</p>)}
        </div>
        <ProfitBars rows={rows} lang={lang} />
      </div>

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

// One bar a truck on a shared scale, a loss in red and parentheses. A big
// fleet shows its best and worst; the table has everyone.
function ProfitBars({ rows, lang }: { rows: CompareTruck[]; lang: PrintLang }) {
  const F = FLEET[lang];
  const ranked = rows.filter(hasActivity);
  if (!ranked.length) return <div />;
  const many = ranked.length > 10;
  const shown = many ? [...ranked.slice(0, 6), ...ranked.slice(-4)] : ranked;
  const max = Math.max(...shown.map((r) => Math.abs(r.profit))) || 1;
  return (
    <div className="rp-block">
      <h3 className="rp-h">{many ? F.bestWorst(6, 4) : F.profitBy}</h3>
      <ul className="fl-bars">
        {shown.map((r, i) => (
          <li key={r.truck.id} className={many && i === 6 ? "gap" : undefined}>
            <span className="fl-name">{r.truck.fleet_no}</span>
            <span className="fl-track">{Math.abs(r.profit) >= 0.5 ? <i className={r.profit < 0 ? "loss" : undefined} style={{ width: `${(Math.abs(r.profit) / max) * 100}%` }} /> : null}</span>
            <span className={"fl-v" + (r.profit <= -0.5 ? " neg" : "")}>{acct0(r.profit)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
