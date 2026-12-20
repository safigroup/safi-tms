"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { earnedUsd, m0, m2, n2, num, today } from "@/lib/format";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { TripLedgerBody } from "@/lib/components/TripLedgerBody";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { catLabel, printDate, printMonth, printSpan, type PrintLang } from "@/lib/print/translations";
import { CAPITAL_CATEGORIES, NON_CASH_CATEGORIES } from "@/lib/trucks/costs";
import { isEmpty, plainWords } from "@/lib/reports/summary";
import { collectionFigures, dataChecks, payState, tripRows, unitFigures, type TripRow } from "@/lib/reports/detail";
import type { Breakeven, CategoryAmount, TruckCost, TruckReport, TruckReportTrip } from "@/lib/types";

// The printed truck report, in three depths:
//   summary  one page for the truck's owner: the truck, its result, the
//            plain-words summary, where the money went, per trip / km /
//            day, and its payback
//   full     that page, then every trip, every cost and the data checks
//   ledgers  all of that, then each trip's ledger on its own page
// Every page carries the truck, the period and "Page n of m" at its foot.
export type PrintDepth = "summary" | "full" | "ledgers";

// Whole dollars on the first page, cents in the detail. A loss or a
// negative balance is shown in parentheses, as accounts are.
export const whole = (n: number) => {
  const r = Math.round(n);
  return (r === 0 ? 0 : r).toLocaleString("en-US");
};
export const acct0 = (n: number) => (n <= -0.5 ? `(${whole(-n)})` : whole(n));
export const acct2 = (n: number) => (n <= -0.005 ? `(${n2(-n)})` : n2(Math.max(0, n)));
const pct = (part: number, whole_: number) => Math.round((part / whole_) * 100);

// "24%", "24 %".
export const pctText = (lang: PrintLang, n: string | number) => (lang === "fr" ? `${n}\u00a0%` : `${n}%`);

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const pluralFr = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n <= 1 ? one : many}`;

export const WORDS = {
  en: {
    title: "Truck report",
    allTimeTo: (d: string) => `All time, to ${d}`,
    fromOn: (d: string) => `From ${d}`,
    upTo: (d: string) => `Up to ${d}`,
    printed: (d: string) => `Printed ${d}`,
    inUsd: "Amounts in USD",
    fleetNo: "Fleet no.",
    plate: "Plate",
    trailerNow: "Current trailer",
    makeModel: "Make / model",
    type: "Type",
    bought: "Bought",
    types: { flatbed: "Flatbed", tanker: "Tanker", tipper: "Tipper", other: "Other" } as Record<string, string>,
    outOfService: "out of service",
    earned: "Earned",
    costs: "Costs",
    profit: "Profit",
    loss: "Loss",
    collected: "Collected",
    trips: (n: number) => plural(n, "trip", "trips"),
    costSplit: (a: string, b: string) => `trips ${a} · owning ${b}`,
    kept: (c: number) => (c < 1 ? "under 1¢ of every $1 earned" : `${c}¢ of every $1 earned`),
    spentPer: (x: string) => `spent ${x} for every $1 earned`,
    nothingEarned: "nothing earned",
    ofEarned: (p: number) => `${p}% of earned`,
    overdue: (x: string) => `${x} overdue`,
    inShort: "In short",
    money: "Where the money went",
    share: "% of earned",
    tripCosts: "Trip costs",
    owningCosts: "Owning costs",
    leftAfterTrips: "Left after trip costs",
    otherTypes: (n: number) => `${n} other types`,
    litresAt: (l: string, p: string) => `${l} L at ${p} a litre`,
    bookEntry: "book entry, no cash",
    none: "None in this period.",
    units: "Per trip, per km, per day",
    avgTrip: "The average trip",
    eachKm: "Each kilometre",
    fuel: "Fuel",
    daysH: "Days",
    left: "Left",
    allCosts: "All costs",
    withOwning: (x: string) => `With its share of owning costs: ${x}.`,
    kmBasis: (out: number) => `Routes counted one way, plus empty returns.${out ? ` ${plural(out, "trip", "trips")} with no route distance left out.` : ""}`,
    kmPerL: "km per litre",
    lPer100: "L per 100 km",
    fuelPerKm: "Fuel per km",
    fuelBasis: (out: number) => `Trips with litres logged for all their fuel${out ? `; ${plural(out, "other", "others")} left out` : ""}.`,
    loadedShare: (p: number, a: number, b: number) => `Had a load on ${p}% of days (${a.toLocaleString("en-US")} of ${b.toLocaleString("en-US")}).`,
    avgTripDays: "Average trip",
    lateTrips: "Late trips",
    profitPerDay: "Profit a day",
    lossPerDay: "Loss a day",
    nDays: (n: number) => plural(n, "day", "days"),
    tripDays: (d: number) => `${d.toFixed(1)} days`,
    lateOf: (a: number, b: number) => `${a} of ${b}`,
    payback: "Payback",
    tripsH: "Trips",
    tripsSub: (n: number) => `${plural(n, "trip", "trips")} loaded in this period, newest first`,
    inclExtras: (amount: string) => `incl. ${amount} extras`,
    col: { trip: "Trip", route: "From → To", trailer: "Trailer", days: "Days", km: "Km", earned: "Earned", costs: "Costs", left: "Left", paid: "Paid" },
    total: "Total",
    soFar: "so far",
    late: "late",
    target: (n: number) => `target ${n}`,
    pay: {
      paid: "Paid",
      overdue: "Overdue",
      part_paid: "Part paid",
      invoiced: "Invoiced",
      part_invoiced: "Part invoiced",
      not_invoiced: "Not invoiced",
      none: "—",
    },
    ofAmount: (a: string, b: string) => `${a} of ${b}`,
    invoicedAmt: (a: string) => `${a} invoiced`,
    collectedSub: "collected",
    notDue: "not due yet",
    noTrips: "No trips loaded in this period.",
    costsFull: "Costs in full",
    byType: "Trip costs by type",
    owningH: "Owning costs",
    colType: "Type",
    colAmount: "Amount",
    colDate: "Date",
    colEntry: "Type and description",
    withoutLitres: (x: string) => `${x} logged without litres, not in the average`,
    emptyLegs: "Of which, driving back empty",
    totalTrip: "Total trip costs",
    totalOwning: "Total owning costs",
    entries: (n: number) => plural(n, "entry", "entries"),
    capitalNote: (x: string) => `Not counted above: ${x} spent buying the truck in this period (purchase, clearing, registration). It's tracked under Payback on page 1.`,
    notesWarn: "Before you rely on these figures",
    notesInfo: "Worth knowing",
    moreTrips: (n: number) => `and ${n} more`,
    ratesMissing: (c: string) => `Collected leaves out invoices in ${c}: no exchange rate on file.`,
    salariesHidden: "Driver salaries are left out: only owners, admins and finance see them.",
    page: "Page",
    of: "of",
  },
  fr: {
    title: "Rapport du camion",
    allTimeTo: (d: string) => `Depuis le début, jusqu'au ${d}`,
    fromOn: (d: string) => `Depuis le ${d}`,
    upTo: (d: string) => `Jusqu'au ${d}`,
    printed: (d: string) => `Imprimé le ${d}`,
    inUsd: "Montants en USD",
    fleetNo: "N° de parc",
    plate: "Immatriculation",
    trailerNow: "Remorque actuelle",
    makeModel: "Marque / modèle",
    type: "Type",
    bought: "Acheté le",
    types: { flatbed: "Plateau", tanker: "Citerne", tipper: "Benne", other: "Autre" } as Record<string, string>,
    outOfService: "hors service",
    earned: "Recettes",
    costs: "Coûts",
    profit: "Bénéfice",
    loss: "Perte",
    collected: "Encaissé",
    trips: (n: number) => pluralFr(n, "voyage", "voyages"),
    costSplit: (a: string, b: string) => `voyages ${a} · camion ${b}`,
    kept: (c: number) => (c < 1 ? "moins de 1 ¢ gardé par dollar gagné" : `${c} ¢ ${c === 1 ? "gardé" : "gardés"} par dollar gagné`),
    spentPer: (x: string) => `${x} dépensés par dollar gagné`,
    nothingEarned: "aucune recette",
    ofEarned: (p: number) => `${p}\u00a0% des recettes`,
    overdue: (x: string) => `${x} en retard`,
    inShort: "En bref",
    money: "Où est allé l'argent",
    share: "% des recettes",
    tripCosts: "Coûts des voyages",
    owningCosts: "Coûts du camion",
    leftAfterTrips: "Reste après coûts des voyages",
    otherTypes: (n: number) => `${n} autres types`,
    litresAt: (l: string, p: string) => `${l} L à ${p} le litre`,
    bookEntry: "non décaissé",
    none: "Aucun sur cette période.",
    units: "Par voyage, par km, par jour",
    avgTrip: "Le voyage moyen",
    eachKm: "Chaque kilomètre",
    fuel: "Carburant",
    daysH: "Jours",
    left: "Reste",
    allCosts: "Tous coûts",
    withOwning: (x: string) => `Avec sa part des coûts du camion : ${x}.`,
    kmBasis: (out: number) => `Itinéraires comptés dans un sens, plus les retours à vide.${out ? ` ${pluralFr(out, "voyage", "voyages")} sans distance d'itinéraire ${out <= 1 ? "n'est pas compté" : "ne sont pas comptés"}.` : ""}`,
    kmPerL: "km par litre",
    lPer100: "L aux 100 km",
    fuelPerKm: "Carburant par km",
    fuelBasis: (out: number) => `Voyages dont tout le carburant a ses litres${out ? ` ; ${pluralFr(out, "autre", "autres")} non ${out <= 1 ? "compté" : "comptés"}` : ""}.`,
    loadedShare: (p: number, a: number, b: number) => `Chargé ${p}\u00a0% des jours (${a.toLocaleString("en-US")} sur ${b.toLocaleString("en-US")}).`,
    avgTripDays: "Voyage moyen",
    lateTrips: "Voyages en retard",
    profitPerDay: "Bénéfice par jour",
    lossPerDay: "Perte par jour",
    nDays: (n: number) => pluralFr(n, "jour", "jours"),
    tripDays: (d: number) => `${d.toFixed(1)} jours`,
    lateOf: (a: number, b: number) => `${a} sur ${b}`,
    payback: "Retour sur investissement",
    tripsH: "Voyages",
    tripsSub: (n: number) => `${pluralFr(n, "voyage chargé", "voyages chargés")} sur la période, du plus récent au plus ancien`,
    inclExtras: (amount: string) => `dont ${amount} de frais suppl.`,
    col: { trip: "Voyage", route: "Départ → Arrivée", trailer: "Remorque", days: "Jours", km: "Km", earned: "Recettes", costs: "Coûts", left: "Reste", paid: "Payé" },
    total: "Total",
    soFar: "en cours",
    late: "en retard",
    target: (n: number) => `objectif ${n}`,
    pay: {
      paid: "Payé",
      overdue: "En retard",
      part_paid: "Payé en partie",
      invoiced: "Facturé",
      part_invoiced: "Facturé en partie",
      not_invoiced: "Non facturé",
      none: "—",
    },
    ofAmount: (a: string, b: string) => `${a} sur ${b}`,
    invoicedAmt: (a: string) => `${a} facturés`,
    collectedSub: "encaissé",
    notDue: "pas encore échu",
    noTrips: "Aucun voyage chargé sur cette période.",
    costsFull: "Détail des coûts",
    byType: "Coûts des voyages par type",
    owningH: "Coûts du camion",
    colType: "Type",
    colAmount: "Montant",
    colDate: "Date",
    colEntry: "Type et libellé",
    withoutLitres: (x: string) => `${x} saisis sans litres, hors moyenne`,
    emptyLegs: "Dont retours à vide",
    totalTrip: "Total des coûts des voyages",
    totalOwning: "Total des coûts du camion",
    entries: (n: number) => pluralFr(n, "écriture", "écritures"),
    capitalNote: (x: string) => `Non compté ci-dessus : ${x} dépensés pour acheter le camion sur cette période (achat, dédouanement, immatriculation). Suivi sous «\u00a0Retour sur investissement\u00a0» en page 1.`,
    notesWarn: "Avant de vous fier à ces chiffres",
    notesInfo: "Bon à savoir",
    moreTrips: (n: number) => `et ${n} de plus`,
    ratesMissing: (c: string) => `Encaissé ne compte pas les factures en ${c} : aucun taux de change enregistré.`,
    salariesHidden: "Les salaires des chauffeurs ne sont pas comptés : seuls les propriétaires, les administrateurs et la finance les voient.",
    page: "Page",
    of: "sur",
  },
};
export type Words = (typeof WORDS)["en"];

// The period as printed: its dates, or "All time, to <today>".
export function periodLabel(W: Words, lang: PrintLang, r: { from: string | null; to: string | null }, todayIso: string) {
  if (r.from && r.to) return printSpan(lang, r.from, r.to);
  if (r.from) return W.fromOn(printDate(lang, r.from));
  if (r.to) return W.upTo(printDate(lang, r.to));
  return W.allTimeTo(printDate(lang, todayIso));
}

// The paper the sheet prints on: A4 less globals.css's 16mm margins.
const PAGE = { widthMm: 178, heightPx: (265 * 96) / 25.4 };

// A truck's summary is one page, whatever it has to say: each is laid out
// off screen at the paper's width and, if it runs over, scaled down to fit.
// Run from a layout effect, so before the page's own effect opens the
// print dialog.
export function fitSummaryPages(sheet: HTMLElement) {
  const pages = [...sheet.querySelectorAll<HTMLElement>(".rp-first")];
  pages.forEach((page) => page.style.removeProperty("zoom"));
  const was = sheet.style.cssText;
  sheet.style.cssText = `display:block;position:absolute;visibility:hidden;left:0;top:0;width:${PAGE.widthMm}mm`;
  const heights = pages.map((page) => page.getBoundingClientRect().height);
  sheet.style.cssText = was;
  const room = PAGE.heightPx - 6;
  pages.forEach((page, i) => {
    if (heights[i] > room) page.style.setProperty("zoom", String(Math.max(0.6, room / heights[i])));
  });
}

// The page footer, in the margin: what this is on the left, "Page 2 of 5"
// on the right. `page` is a CSS named page, or "" for every page. Chrome
// and Edge print margin boxes; elsewhere the footer is simply left off.
export function footerCss(W: Words, label: string, page = "", size = "") {
  const font = "font: 7.5pt Helvetica, Arial, sans-serif; color: #555";
  return `@page ${page} {
    ${size ? `size: ${size};` : ""}
    @bottom-left { content: ${cssString(label)}; ${font} }
    @bottom-right { content: ${cssString(W.page + " ")} counter(page) ${cssString(" " + W.of + " ")} counter(pages); ${font} }
  }`;
}

// What a truck's pages say in their footer.
export function truckLabel(W: Words, company: string, report: TruckReport, period: string) {
  const name = [report.truck.fleet_no, report.truck.horse_reg].filter(Boolean).join(" · ");
  return [company, `${W.title} ${name}`, period].filter(Boolean).join(" · ");
}

// A CSS string.
const cssString = (s: string) => `"${s.replace(/[\\"]/g, "\\$&").replace(/[\r\n]+/g, " ")}"`;

export function TruckReportSheet({ report, lang, depth, onDone }: { report: TruckReport; lang: PrintLang; depth: PrintDepth; onDone: () => void }) {
  const timeZone = useCompanyTimeZone();
  const company = useCompany();
  const sheetRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (sheetRef.current) fitSummaryPages(sheetRef.current);
  }, [report, lang]);
  useEffect(() => {
    const handler = () => onDone();
    window.addEventListener("afterprint", handler);
    return () => window.removeEventListener("afterprint", handler);
  }, [onDone]);

  const W = WORDS[lang];
  const todayIso = today(timeZone);

  return createPortal(
    <div id="sheet" className="rp" lang={lang} ref={sheetRef}>
      <style>{footerCss(W, truckLabel(W, company.name, report, periodLabel(W, lang, report, todayIso)))}</style>
      <SummaryPage report={report} lang={lang} todayIso={todayIso} />

      {depth !== "summary" ? (
        <section className="rp-detail">
          <TripsTable report={report} W={W} lang={lang} />
          <CostsInFull report={report} W={W} lang={lang} />
          <Notes report={report} W={W} lang={lang} />
        </section>
      ) : null}

      {depth === "ledgers"
        ? report.trips.map((tr) => tr.costs ? (
            <section key={tr.trip_id} className="rp-ledger">
              <TripLedgerBody trip={tr} costs={tr.costs} allocations={tr.allocations} lang={lang} slim />
            </section>
          ) : null)
        : null}
    </div>,
    document.body,
  );
}

// One truck on one page: the first page of its own report, and its page in
// the fleet pack (fleet-sheet.tsx). `page` names its CSS page, for a footer
// of its own.
export function SummaryPage({ report, lang, todayIso, page }: { report: TruckReport; lang: PrintLang; todayIso: string; page?: string }) {
  const W = WORDS[lang];
  const prev = report.previous;
  const previousLabel = prev ? printSpan(lang, prev.from, prev.to, prev.to.slice(0, 4) !== todayIso.slice(0, 4)) : null;
  return (
    <section className="rp-first" style={page ? { page } : undefined}>
      <div className="ih">
        <Letterhead />
        <div className="im">
          <div className="big">{W.title}</div>
          {periodLabel(W, lang, report, todayIso)}<br />
          {W.printed(printDate(lang, todayIso))}<br />
          {W.inUsd}
        </div>
      </div>
      <TruckBlock report={report} W={W} lang={lang} />
      <Figures report={report} W={W} />
      <ShortLines report={report} W={W} lang={lang} previousLabel={previousLabel} />
      <div className="rp-cols">
        <MoneySummary report={report} W={W} lang={lang} />
        <UnitsSummary report={report} W={W} todayIso={todayIso} />
      </div>
      <Payback breakeven={report.breakeven} purchaseDate={report.truck.purchase_date} W={W} lang={lang} />
    </section>
  );
}

function TruckBlock({ report, W, lang }: { report: TruckReport; W: Words; lang: PrintLang }) {
  const t = report.truck;
  const type = W.types[t.truck_type] ?? t.truck_type;
  const cells: [string, ReactNode][] = [
    [W.fleetNo, t.fleet_no],
    [W.plate, t.horse_reg || "—"],
    [W.trailerNow, t.trailer_reg || "—"],
    [W.makeModel, t.make_model || "—"],
    [W.type, t.is_active ? type : `${type} · ${W.outOfService}`],
    [W.bought, t.purchase_date ? printDate(lang, t.purchase_date) : "—"],
  ];
  return (
    <div className="rp-truck">
      {cells.map(([k, v]) => (
        <div key={k}>
          <span className="k">{k}</span>
          <span className="v">{v}</span>
        </div>
      ))}
    </div>
  );
}

function Figures({ report: r, W }: { report: TruckReport; W: Words }) {
  const paid = collectionFigures(r);
  const loss = r.margin <= -0.5;
  const figs: { k: string; v: string; n: string; tone?: string }[] = [
    { k: W.earned, v: whole(r.tripRevenue), n: W.trips(r.trips.length) },
    { k: W.costs, v: whole(r.totalExpenses), n: W.costSplit(whole(r.tripExpenses), whole(r.standingExpenses)) },
    {
      k: loss ? W.loss : W.profit,
      v: acct0(r.margin),
      n: r.tripRevenue <= 0 ? W.nothingEarned : loss ? W.spentPer(n2(r.totalExpenses / r.tripRevenue)) : W.kept(pct(r.margin, r.tripRevenue)),
      tone: loss ? "neg" : undefined,
    },
    {
      k: W.collected,
      v: paid.revenue > 0 ? whole(paid.collected) : "—",
      n: paid.revenue > 0
        ? [W.ofEarned(pct(paid.collected, paid.revenue)), paid.overdue >= 0.5 ? W.overdue(whole(paid.overdue)) : null].filter(Boolean).join(" · ")
        : W.nothingEarned,
    },
  ];
  return (
    <div className="rp-figs">
      {figs.map((f) => (
        <div key={f.k}>
          <span className="k">{f.k}</span>
          <span className={"v" + (f.tone ? " " + f.tone : "")}>{f.v}</span>
          <span className="n">{f.n}</span>
        </div>
      ))}
    </div>
  );
}

function ShortLines({ report, W, lang, previousLabel }: { report: TruckReport; W: Words; lang: PrintLang; previousLabel: string | null }) {
  const lines = plainWords(report, previousLabel, { lang, print: true });
  // What makes these figures incomplete, said here too: the summary goes
  // out without the notes. The full report names the trips.
  const caveats = [
    ...dataChecks(report, lang).filter((c) => c.tone === "warn" || c.key === "running").map((c) => c.text),
    ...(report.paymentRatesMissing.length ? [W.ratesMissing(report.paymentRatesMissing.join(", "))] : []),
    ...(report.salariesHidden ? [W.salariesHidden] : []),
  ];
  return (
    <div className="rp-block">
      <h3 className="rp-h">{W.inShort}</h3>
      <ul className="rp-short">
        {lines.map((l) => (
          <li key={l.key} className={l.tone}>
            <b>{l.lead}</b> {l.text}
          </li>
        ))}
      </ul>
      {caveats.map((c) => <p key={c} className="rp-hint rp-caveat">{c}</p>)}
    </div>
  );
}

// The three biggest costs of a group by name, and the rest in one line.
function topCosts(rows: CategoryAmount[], keep = 3) {
  if (rows.length <= keep + 1) return { shown: rows, rest: null };
  const rest = rows.slice(keep);
  return { shown: rows.slice(0, keep), rest: { count: rest.length, amountUsd: rest.reduce((s, c) => s + c.amountUsd, 0) } };
}

function MoneySummary({ report: r, W, lang }: { report: TruckReport; W: Words; lang: PrintLang }) {
  const base = r.tripRevenue > 0 ? r.tripRevenue : 0;
  const share = (n: number) => {
    if (base <= 0) return "";
    const p = (Math.abs(n) / base) * 100;
    return p > 0 && p < 0.5 ? "<1" : String(Math.round(p));
  };
  const left = r.tripRevenue - r.tripExpenses;
  const loss = r.margin <= -0.5;
  const trip = topCosts(r.tripExpensesByCategory);
  const own = topCosts(r.standingExpensesByCategory);

  const row = (key: string, label: ReactNode, amount: string, s: string, cls = "") => (
    <tr key={key} className={cls}>
      <td>{label}</td>
      <td className="num">{amount}</td>
      <td className="num pc">{s}</td>
    </tr>
  );
  const lines = (g: ReturnType<typeof topCosts>, prefix: string) => (
    <>
      {g.shown.map((c) => row(
        prefix + c.category,
        <>
          {catLabel(lang, c.category)}
          {c.liters && c.avgPricePerLiterUsd ? <span className="sub"> · {W.litresAt(num(c.liters), n2(c.avgPricePerLiterUsd))}</span> : null}
          {NON_CASH_CATEGORIES.has(c.category) ? <span className="sub"> · {W.bookEntry}</span> : null}
        </>,
        whole(c.amountUsd),
        share(c.amountUsd),
        "cat",
      ))}
      {g.rest ? row(prefix + "rest", W.otherTypes(g.rest.count), whole(g.rest.amountUsd), share(g.rest.amountUsd), "cat") : null}
    </>
  );

  return (
    <div className="rp-block">
      <h3 className="rp-h">{W.money}</h3>
      <table className="rp-pl">
        <thead>
          <tr><th /><th className="num">USD</th><th className="num pc">{base > 0 ? "%" : ""}</th></tr>
        </thead>
        <tbody>
          {row("rev", W.earned, whole(r.tripRevenue), base > 0 ? "100" : "", "top")}
          {row("trip", W.tripCosts, whole(r.tripExpenses), share(r.tripExpenses), "grp")}
          {r.tripExpensesByCategory.length ? lines(trip, "t-") : null}
          {row("left", W.leftAfterTrips, acct0(left), share(left), "sub-total")}
          {row("own", W.owningCosts, whole(r.standingExpenses), share(r.standingExpenses), "grp")}
          {r.standingExpensesByCategory.length ? lines(own, "o-") : null}
          {row("net", loss ? W.loss : W.profit, acct0(r.margin), share(r.margin), "net" + (loss ? " neg" : ""))}
        </tbody>
      </table>
    </div>
  );
}

function UnitsSummary({ report, W, todayIso }: { report: TruckReport; W: Words; todayIso: string }) {
  const { perTrip, perKm, fuel, days } = unitFigures(report, todayIso);
  if (!perTrip && !perKm && !fuel && !days) return <div />;
  const fig = (k: string, v: string, neg = false) => (
    <div key={k}>
      <span className="k">{k}</span>
      <span className={"v" + (neg ? " neg" : "")}>{v}</span>
    </div>
  );
  const kmLeft = perKm ? perKm.profit ?? perKm.revenue - perKm.tripCosts : 0;
  return (
    <div className="rp-block">
      <h3 className="rp-h">{W.units}</h3>
      <div className="rp-units">
        {perTrip ? (
          <div className="rp-unit">
            <div className="rp-unit-h">{W.avgTrip} <span>{W.trips(perTrip.trips)}</span></div>
            <div className="rp-unit-figs">
              {fig(W.earned, whole(perTrip.revenue))}
              {fig(W.tripCosts, whole(perTrip.tripCosts))}
              {fig(W.left, acct0(perTrip.left), perTrip.left <= -0.5)}
            </div>
            {report.standingExpenses > 0 ? <p className="rp-hint">{W.withOwning(acct0(perTrip.profit))}</p> : null}
          </div>
        ) : null}
        {perKm ? (
          <div className="rp-unit">
            <div className="rp-unit-h">{W.eachKm} <span>{whole(perKm.km)} km</span></div>
            <div className="rp-unit-figs">
              {fig(W.earned, n2(perKm.revenue))}
              {fig(perKm.allCosts === null ? W.tripCosts : W.allCosts, n2(perKm.allCosts ?? perKm.tripCosts))}
              {fig(perKm.profit === null ? W.left : W.profit, acct2(kmLeft), kmLeft <= -0.005)}
            </div>
            <p className="rp-hint">{W.kmBasis(perKm.leftOut)}</p>
          </div>
        ) : null}
        {fuel ? (
          <div className="rp-unit">
            <div className="rp-unit-h">{W.fuel} <span>{W.trips(fuel.trips)}</span></div>
            <div className="rp-unit-figs">
              {fig(W.kmPerL, fuel.kmPerLitre.toFixed(2))}
              {fig(W.lPer100, fuel.litresPer100.toFixed(1))}
              {fig(W.fuelPerKm, n2(fuel.costPerKm))}
            </div>
            <p className="rp-hint">{W.fuelBasis(fuel.leftOut)}</p>
          </div>
        ) : null}
        {days ? (
          <div className="rp-unit">
            <div className="rp-unit-h">{W.daysH} <span>{W.nDays(days.total)}</span></div>
            <p className="rp-unit-line">{W.loadedShare(Math.round(days.share * 100), days.onTrip, days.total)}</p>
            <div className="rp-unit-figs">
              {fig(W.avgTripDays, days.avgTripDays === null ? "—" : W.tripDays(days.avgTripDays))}
              {fig(W.lateTrips, perTrip ? W.lateOf(days.late, perTrip.trips) : "—")}
              {fig(days.profitPerDay <= -0.5 ? W.lossPerDay : W.profitPerDay, whole(Math.abs(days.profitPerDay)), days.profitPerDay <= -0.5)}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// Payback in a sentence or two, with a bar for how far along it is.
function paybackWords(b: Breakeven, purchaseDate: string | null, lang: PrintLang): { lead: string; text: string; pct: number | null; done: boolean } {
  const fr = lang === "fr";
  if (b.status === "no_data") {
    return fr
      ? { lead: "Rien à analyser pour l'instant.", text: "Ce camion n'a ni date d'achat, ni voyages, ni coûts.", pct: null, done: false }
      : { lead: "Nothing to go on yet.", text: "This truck has no purchase date, trips or costs.", pct: null, done: false };
  }
  if (b.status === "no_investment") {
    return fr
      ? { lead: "Impossible à dire pour l'instant.", text: "Le coût d'achat de ce camion n'a pas été saisi.", pct: null, done: false }
      : { lead: "Can't say yet.", text: "What this truck cost to buy hasn't been logged.", pct: null, done: false };
  }
  const done = b.status === "reached" && b.recovered >= b.investment;
  const p = done ? 100 : Math.max(0, Math.min(99, Math.round((b.recovered / b.investment) * 100)));
  const signed = (n: number) => (n < 0 ? `−${m0(-n)}` : m0(n));
  const start = purchaseDate
    ? fr ? `Acheté le ${printDate(lang, b.startDate)}` : `Bought ${printDate(lang, b.startDate)}`
    : fr ? `Compté depuis le ${printDate(lang, b.startDate)}, sa première activité` : `Counted from ${printDate(lang, b.startDate)}, its first activity`;
  const facts = fr
    ? `${start}, pour ${m0(b.investment)}. Récupéré à ce jour : ${signed(b.recovered)}.`
    : `${start}, for ${m0(b.investment)}. Earned back so far: ${signed(b.recovered)}.`;
  const basis = "basisMonths" in b
    ? fr
      ? b.basisMonths === 1 ? "son dernier mois complet" : `ses ${b.basisMonths} derniers mois complets`
      : b.basisMonths === 1 ? "its last full month" : `its last ${b.basisMonths} full months`
    : "";
  const pc = fr ? `${p}\u00a0%` : `${p}%`;
  switch (b.status) {
    case "reached":
      return {
        lead: fr
          ? done ? `Rentabilisé en ${printMonth(lang, b.reachedOn)}.` : `Rentabilisé en ${printMonth(lang, b.reachedOn)}, mais repassé en dessous depuis.`
          : done ? `Paid for itself in ${printMonth(lang, b.reachedOn)}.` : `Paid for itself in ${printMonth(lang, b.reachedOn)}, but has slipped back since.`,
        text: facts,
        pct: p,
        done,
      };
    case "projected":
      return {
        lead: fr
          ? `${pc} récupéré ; au rythme récent, entièrement rentabilisé vers ${printMonth(lang, b.projectedOn)}.`
          : `${pc} paid back; at the recent pace, fully paid back around ${printMonth(lang, b.projectedOn)}.`,
        text: facts + (fr ? ` Une projection linéaire sur ${basis}, pas une prévision.` : ` A straight line from ${basis}, not a forecast.`),
        pct: p,
        done,
      };
    case "not_on_track":
      return {
        lead: fr ? `${pc} récupéré, sans progression.` : `${pc} paid back, and not getting closer.`,
        text: facts + (fr ? ` Sur ${basis}, il a coûté plus qu'il n'a rapporté.` : ` Over ${basis} it cost more than it earned.`),
        pct: p,
        done,
      };
    default:
      return {
        lead: fr ? `${pc} récupéré à ce jour.` : `${pc} paid back so far.`,
        text: facts + (fr ? " Il faut un mois complet d'historique pour estimer une date." : " It needs one full month of history before a date can be estimated."),
        pct: p,
        done,
      };
  }
}

function Payback({ breakeven, purchaseDate, W, lang }: { breakeven: Breakeven; purchaseDate: string | null; W: Words; lang: PrintLang }) {
  const w = paybackWords(breakeven, purchaseDate, lang);
  return (
    <div className="rp-block rp-payback">
      <h3 className="rp-h">{W.payback}</h3>
      <p><b>{w.lead}</b> {w.text}</p>
      {w.pct !== null ? (
        <div className={"rp-meter" + (w.done ? " done" : "")}><span style={{ width: `${w.pct}%` }} /></div>
      ) : null}
      {w.pct !== null ? (
        <p className="rp-hint">
          {lang === "fr"
            ? "Récupéré : les recettes moins les coûts des voyages et du camion depuis l'achat. L'amortissement n'est pas compté, c'est le prix d'achat une seconde fois, sur le papier."
            : "Earned back is revenue less trip and owning costs since it was bought. Depreciation is left out: it's the purchase price again, on paper."}
        </p>
      ) : null}
    </div>
  );
}

function paidCell(W: Words, t: TruckReportTrip): { main: string; sub?: string } {
  const f = t.facts;
  const state = payState(t);
  switch (state) {
    case "overdue": return { main: W.pay.overdue, sub: whole(f.overdue_usd) };
    case "part_paid": return { main: W.pay.part_paid, sub: W.ofAmount(whole(f.collected_usd), whole(f.invoiced_usd)) };
    case "part_invoiced": return { main: W.pay.part_invoiced, sub: W.invoicedAmt(whole(f.invoiced_usd)) };
    case "invoiced": return { main: W.pay.invoiced, sub: W.notDue };
    default: return { main: W.pay[state] };
  }
}

function daysCell(W: Words, x: TripRow): { main: string; sub?: string } {
  const late = x.flags.includes("late") && x.trip.target_days ? `${W.late}, ${W.target(x.trip.target_days)}` : null;
  const sub = [x.running && x.days !== null ? W.soFar : null, late].filter(Boolean).join(", ") || undefined;
  return { main: x.days === null ? "—" : String(x.days), sub };
}

function TripsTable({ report, W, lang }: { report: TruckReport; W: Words; lang: PrintLang }) {
  const rows = tripRows(report);
  const paid = collectionFigures(report);
  const sum = (pick: (x: TripRow) => number) => rows.reduce((s, x) => s + pick(x), 0);
  const km = sum((x) => x.km ?? 0);
  const earned = sum((x) => earnedUsd(x.trip));
  const costs = sum((x) => Number(x.trip.cost_usd || 0));
  return (
    <div className="rp-sec">
      <h2 className="rp-title">{W.tripsH} <span>{W.tripsSub(rows.length)}</span></h2>
      {rows.length ? (
        <table className="rp-table rp-trips">
          <thead>
            <tr>
              <th>{W.col.trip}</th>
              <th>{W.col.route}</th>
              <th>{W.col.trailer}</th>
              <th className="num">{W.col.days}</th>
              <th className="num">{W.col.km}</th>
              <th className="num">{W.col.earned}</th>
              <th className="num">{W.col.costs}</th>
              <th className="num">{W.col.left}</th>
              <th>{W.col.paid}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => {
              const t = x.trip;
              const margin = Number(t.margin_usd || 0);
              const d = daysCell(W, x);
              const p = paidCell(W, t);
              return (
                <tr key={t.trip_id}>
                  <td className="nowrap">
                    {t.trip_no}
                    <span className="sub">{t.actual_load_date ? printDate(lang, t.actual_load_date) : "—"}</span>
                  </td>
                  <td>
                    {t.origin && t.destination ? `${t.origin} → ${t.destination}` : t.route}
                    <span className="sub">{t.customer}</span>
                  </td>
                  <td className="nowrap">{t.trailer_reg || "—"}</td>
                  <td className="num days">{d.main}{d.sub ? <span className="sub">{d.sub}</span> : null}</td>
                  <td className="num">{x.km ? whole(x.km) : "—"}</td>
                  <td className="num">
                    {n2(earnedUsd(t))}
                    {Number(t.extras_usd) > 0 ? <span className="sub">{W.inclExtras(n2(t.extras_usd))}</span> : null}
                  </td>
                  <td className="num">{n2(t.cost_usd)}</td>
                  <td className={"num" + (margin <= -0.005 ? " neg" : "")}>
                    {acct2(margin)}
                    {x.marginPct !== null ? <span className="sub">{pctText(lang, String(Math.round(x.marginPct)).replace("-", "−"))}</span> : null}
                  </td>
                  <td><span className="nowrap">{p.main}</span>{p.sub ? <span className="sub">{p.sub}</span> : null}</td>
                </tr>
              );
            })}
            <tr className="total">
              <td colSpan={3}>{W.total} · {W.trips(rows.length)}</td>
              <td />
              <td className="num">{km ? whole(km) : "—"}</td>
              <td className="num">{n2(earned)}</td>
              <td className="num">{n2(costs)}</td>
              <td className={"num" + (earned - costs <= -0.005 ? " neg" : "")}>{acct2(earned - costs)}</td>
              <td>{paid.revenue > 0 ? <>{whole(paid.collected)}<span className="sub">{W.collectedSub}</span></> : "—"}</td>
            </tr>
          </tbody>
        </table>
      ) : <p className="rp-empty">{W.noTrips}</p>}
    </div>
  );
}

// Owning costs grouped by type, biggest first. A book entry repeated every
// month (depreciation) is one line, not twelve.
function owningGroups(report: TruckReport) {
  const entries = report.standingCosts.filter((c) => !CAPITAL_CATEGORIES.has(c.category));
  return report.standingExpensesByCategory.map((cat) => {
    const rows = entries.filter((c) => c.category === cat.category).sort((a, b) => a.incurred_on.localeCompare(b.incurred_on) || a.id.localeCompare(b.id));
    return { category: cat.category, total: cat.amountUsd, rows, collapse: NON_CASH_CATEGORIES.has(cat.category) && rows.length > 1 };
  });
}

function CostsInFull({ report: r, W, lang }: { report: TruckReport; W: Words; lang: PrintLang }) {
  const base = r.tripRevenue > 0 ? r.tripRevenue : 0;
  const share = (n: number) => (base > 0 ? pctText(lang, (n / base) * 100 < 0.5 && n > 0 ? "<1" : Math.round((n / base) * 100)) : "—");
  const groups = owningGroups(r);
  const native = (c: TruckCost) => (c.currency !== "USD" ? ` · ${m2(c.amount, c.currency)}` : "");
  return (
    <div className="rp-sec">
      <h2 className="rp-title">{W.costsFull}</h2>

      <h3 className="rp-h">{W.byType}</h3>
      {r.tripExpensesByCategory.length ? (
        <table className="rp-table rp-costs">
          <thead><tr><th>{W.colType}</th><th className="num">{W.colAmount}</th><th className="num">{W.share}</th></tr></thead>
          <tbody>
            {r.tripExpensesByCategory.map((c) => (
              <tr key={c.category}>
                <td>
                  {catLabel(lang, c.category)}
                  {c.liters && c.avgPricePerLiterUsd ? (
                    <span className="sub">
                      {W.litresAt(num(c.liters), n2(c.avgPricePerLiterUsd))}
                      {c.withoutLitersUsd ? ` · ${W.withoutLitres(n2(c.withoutLitersUsd))}` : ""}
                    </span>
                  ) : null}
                </td>
                <td className="num">{n2(c.amountUsd)}</td>
                <td className="num">{share(c.amountUsd)}</td>
              </tr>
            ))}
            <tr className="total"><td>{W.totalTrip}</td><td className="num">{n2(r.tripExpenses)}</td><td className="num">{share(r.tripExpenses)}</td></tr>
            {r.emptyReturnExpenses > 0 ? (
              <tr className="muted"><td>{W.emptyLegs}</td><td className="num">{n2(r.emptyReturnExpenses)}</td><td className="num">{share(r.emptyReturnExpenses)}</td></tr>
            ) : null}
          </tbody>
        </table>
      ) : <p className="rp-empty">{W.none}</p>}

      <h3 className="rp-h">{W.owningH}</h3>
      {groups.length ? (
        <table className="rp-table rp-costs">
          <thead><tr><th>{W.colDate}</th><th>{W.colEntry}</th><th className="num">{W.colAmount}</th></tr></thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.category}>
                <tr className="grp">
                  <td colSpan={2}>{catLabel(lang, g.category)}{NON_CASH_CATEGORIES.has(g.category) ? <span className="sub-inline"> · {W.bookEntry}</span> : null}</td>
                  <td className="num">{g.collapse || g.rows.length < 2 ? "" : n2(g.total)}</td>
                </tr>
                {g.collapse ? (
                  <tr>
                    <td className="nowrap">{printSpan(lang, g.rows[0].incurred_on, g.rows[g.rows.length - 1].incurred_on)}</td>
                    <td>{W.entries(g.rows.length)}</td>
                    <td className="num">{n2(g.total)}</td>
                  </tr>
                ) : g.rows.map((c) => (
                  <tr key={c.id}>
                    <td className="nowrap">{printDate(lang, c.incurred_on)}</td>
                    <td>{(c.description || "—") + native(c)}</td>
                    <td className="num">{n2(c.amount_usd)}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
            <tr className="total"><td colSpan={2}>{W.totalOwning}</td><td className="num">{n2(r.standingExpenses)}</td></tr>
          </tbody>
        </table>
      ) : <p className="rp-empty">{W.none}</p>}
      {r.capitalExpenses > 0 ? <p className="rp-hint">{W.capitalNote(m2(r.capitalExpenses))}</p> : null}
    </div>
  );
}

// The screen's checks, as footnotes naming their trips.
function Notes({ report, W, lang }: { report: TruckReport; W: Words; lang: PrintLang }) {
  const checks = dataChecks(report, lang);
  if (!checks.length || isEmpty(report)) return null;
  const shown = 30;
  return (
    <div className="rp-sec rp-notes">
      <h3 className="rp-h">{checks.some((c) => c.tone === "warn") ? W.notesWarn : W.notesInfo}</h3>
      <ol>
        {checks.map((c) => (
          <li key={c.key}>
            {c.text}
            <span className="sub">
              {c.trips.slice(0, shown).map((t) => t.trip_no).join(", ")}
              {c.trips.length > shown ? ` ${W.moreTrips(c.trips.length - shown)}` : ""}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
