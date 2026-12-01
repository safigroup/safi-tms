import { lab, m0, m2, num } from "@/lib/format";
import { catLabel, type PrintLang } from "@/lib/print/translations";
import type { TruckReport } from "@/lib/types";
import { collectionFigures } from "./detail";

// The truck report in plain words: a headline and a few sentences, each
// worked out by fixed rules from the report's own figures. Nothing here is
// estimated or generated, so a sentence can always be traced to a number
// on the page. The screen reads them in English; the printed report in
// English or French, worded for paper (no "below" pointing at screen panels).

export type Tone = "pos" | "bad" | "info";
// `lead` is the takeaway, `text` the figures behind it.
export type Line = { key: string; tone: Tone; lead: string; text: string };

// Where the lines are read: on screen (English), or printed in either language.
export type Say = { lang: PrintLang; print: boolean };
export const SCREEN: Say = { lang: "en", print: false };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
// French counts 0 and 1 as singular.
export const nb = (n: number, one: string, many: string) => `${n} ${n <= 1 ? one : many}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pct = (part: number, whole: number) => Math.round((part / whole) * 100);
// French sets a (non-breaking) space before %.
export const pc = (s: Say, n: number) => (s.lang === "fr" ? `${n} %` : `${n}%`);
const catName = (s: Say, code: string) => (s.lang === "fr" ? catLabel("fr", code) : cap(lab(code)));

function ordinal(n: number) {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
const ordinalFr = (n: number) => (n === 1 ? "1er" : `${n}e`);

// "A, B and C"; "A, B et C".
function andList(s: Say, items: string[]) {
  const and = s.lang === "fr" ? "et" : "and";
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1)}` : items[0] ?? "";
}

// Under half a dollar either way reads as breaking even at whole dollars.
const even = (n: number) => Math.abs(n) < 0.5;

export function isEmpty(r: TruckReport) {
  return r.trips.length === 0 && even(r.tripRevenue) && even(r.totalExpenses);
}

// The band's title: the period's result in three or four words.
export function headline(r: TruckReport): { text: string; tone: Tone } {
  const name = r.truck.fleet_no;
  if (isEmpty(r)) return { text: `Nothing recorded for ${name}`, tone: "info" };
  if (even(r.margin)) return { text: `${name} broke even`, tone: "info" };
  return r.margin > 0
    ? { text: `${name} made ${m0(r.margin)}`, tone: "pos" }
    : { text: `${name} lost ${m0(-r.margin)}`, tone: "bad" };
}

function result(r: TruckReport, s: Say): Line {
  const name = r.truck.fleet_no;
  const n = r.trips.length;
  const fr = s.lang === "fr";
  const trips = fr ? nb(n, "voyage", "voyages") : plural(n, "trip");
  if (isEmpty(r)) {
    return fr
      ? { key: "result", tone: "info", lead: "Rien d'enregistré sur cette période.", text: "Aucun voyage chargé et aucun coût saisi." }
      : { key: "result", tone: "info", lead: "Nothing recorded in this period.", text: "No trips were loaded and no costs were logged." };
  }
  if (r.tripRevenue <= 0) {
    return {
      key: "result",
      tone: "bad",
      lead: fr ? "Il n'a rien rapporté sur cette période." : "It earned nothing in this period.",
      text: fr
        ? n
          ? `${n === 1 ? "Son voyage n'a" : `Ses ${n} voyages n'ont`} aucune recette saisie, et il a coûté ${m0(r.totalExpenses)}.`
          : `Il n'a chargé aucun voyage et a tout de même coûté ${m0(r.totalExpenses)}.`
        : n
          ? `Its ${trips} ${n === 1 ? "has" : "have"} no revenue recorded, and it cost ${m0(r.totalExpenses)}.`
          : `It loaded no trips and still cost ${m0(r.totalExpenses)}.`,
    };
  }
  if (even(r.margin)) {
    return {
      key: "result",
      tone: "info",
      lead: fr ? "Il est à l'équilibre." : "It broke even.",
      text: fr
        ? `${name} a rapporté ${m0(r.tripRevenue)} sur ${trips} et a coûté autant.`
        : `${name} earned ${m0(r.tripRevenue)} from ${trips} and cost the same to run.`,
    };
  }
  if (r.margin > 0) {
    const cents = pct(r.margin, r.tripRevenue);
    return {
      key: "result",
      tone: "pos",
      lead: fr
        ? cents < 1 ? "Il a gardé moins de 1 cent sur chaque dollar gagné." : `Il a gardé ${nb(cents, "cent", "cents")} sur chaque dollar gagné.`
        : cents < 1 ? "It kept less than 1 cent of every dollar it earned." : `It kept ${plural(cents, "cent")} of every dollar it earned.`,
      text: fr
        ? `${name} a rapporté ${m0(r.tripRevenue)} sur ${trips} pour un coût de ${m0(r.totalExpenses)}, soit un reste de ${m0(r.margin)}.`
        : `${name} earned ${m0(r.tripRevenue)} from ${trips} and cost ${m0(r.totalExpenses)} to run, leaving ${m0(r.margin)}.`,
    };
  }
  return {
    key: "result",
    tone: "bad",
    lead: fr
      ? `Il a dépensé ${m2(r.totalExpenses / r.tripRevenue)} pour chaque dollar gagné.`
      : `It spent ${m2(r.totalExpenses / r.tripRevenue)} for every dollar it earned.`,
    text: fr
      ? `${name} a rapporté ${m0(r.tripRevenue)} sur ${trips} mais a coûté ${m0(r.totalExpenses)}, soit une perte de ${m0(-r.margin)}.`
      : `${name} earned ${m0(r.tripRevenue)} from ${trips} but cost ${m0(r.totalExpenses)} to run, a loss of ${m0(-r.margin)}.`,
  };
}

function biggestCost(r: TruckReport, s: Say): Line | null {
  const top = [...r.tripExpensesByCategory, ...r.standingExpensesByCategory].sort((a, b) => b.amountUsd - a.amountUsd)[0];
  if (!top || top.amountUsd <= 0 || r.totalExpenses <= 0) return null;
  const share = pct(top.amountUsd, r.totalExpenses);
  if (s.lang === "fr") {
    const ofRevenue = r.tripRevenue > 0 ? ` (${nb(pct(top.amountUsd, r.tripRevenue), "cent", "cents")} sur chaque dollar gagné)` : "";
    const fuel = top.liters && top.avgPricePerLiterUsd
      ? ` Cela représente ${num(top.liters)} litres à ${m2(top.avgPricePerLiterUsd)} le litre en moyenne.`
      : "";
    return {
      key: "biggest",
      tone: "info",
      lead: `${catName(s, top.category)} : le coût le plus important.`,
      text: `${m0(top.amountUsd)}, soit ${pc(s, share)} de toutes les dépenses${ofRevenue}.${fuel}`,
    };
  }
  const ofRevenue = r.tripRevenue > 0 ? ` (${plural(pct(top.amountUsd, r.tripRevenue), "cent")} of every dollar earned)` : "";
  const fuel = top.liters && top.avgPricePerLiterUsd
    ? ` That bought ${num(top.liters)} litres at an average of ${m2(top.avgPricePerLiterUsd)} a litre.`
    : "";
  return {
    key: "biggest",
    tone: "info",
    lead: `${catName(s, top.category)} was the biggest cost.`,
    text: `${m0(top.amountUsd)}, which is ${share}% of everything spent${ofRevenue}.${fuel}`,
  };
}

function againstBefore(r: TruckReport, label: string | null, s: Say): Line | null {
  const prev = r.previous;
  if (!prev || !label) return null;
  const prevCosts = prev.tripCosts + prev.owningCosts;
  // Nothing happened in the comparison period: no sentence to write.
  if (prev.trips === 0 && even(prev.revenue) && even(prevCosts)) return null;

  const d = r.margin - prev.profit;
  const nowUp = r.margin >= 0;
  const wasUp = prev.profit >= 0;
  const tone: Tone = even(d) ? "info" : d > 0 ? "pos" : "bad";

  if (s.lang === "fr") {
    // Recettes (feminine) and coûts (masculine): the agreement differs.
    const moved = (now: number, before: number, unchanged: string) => {
      const change = now - before;
      return even(change) ? unchanged : `en ${change > 0 ? "hausse" : "baisse"} de ${m0(Math.abs(change))}`;
    };
    const text = `Recettes ${moved(r.tripRevenue, prev.revenue, "inchangées")}, coûts ${moved(r.totalExpenses, prevCosts, "inchangés")}.`;
    const before = `la période précédente (${label})`;
    const lead = even(d)
      ? `Même résultat que sur ${before}.`
      : nowUp && wasUp
        ? `Bénéfice en ${d > 0 ? "hausse" : "baisse"} de ${m0(Math.abs(d))} par rapport à ${before}.`
        : nowUp
          ? `De retour en bénéfice, après une perte de ${m0(-prev.profit)} sur ${before}.`
          : wasUp
            ? `Passé en perte, après un bénéfice de ${m0(prev.profit)} sur ${before}.`
            : `La perte s'est ${d > 0 ? "réduite" : "creusée"} de ${m0(Math.abs(d))} par rapport à ${before}.`;
    return { key: "before", tone, lead, text };
  }

  const moved = (now: number, before: number, what: string) => {
    const change = now - before;
    return even(change) ? `${what} didn't change` : `${what} ${change > 0 ? "rose" : "fell"} by ${m0(Math.abs(change))}`;
  };
  const text = `${cap(moved(r.tripRevenue, prev.revenue, "revenue"))} and ${moved(r.totalExpenses, prevCosts, "costs")}.`;

  if (even(d)) return { key: "before", tone, lead: `The same result as ${label}.`, text };
  const lead = nowUp && wasUp
    ? `Profit is ${d > 0 ? "up" : "down"} ${m0(Math.abs(d))} compared with ${label}.`
    : nowUp
      ? `Back in profit, after a loss of ${m0(-prev.profit)} in ${label}.`
      : wasUp
        ? `Slipped into a loss, after a profit of ${m0(prev.profit)} in ${label}.`
        : `The loss ${d > 0 ? "shrank" : "grew"} by ${m0(Math.abs(d))} compared with ${label}.`;
  return { key: "before", tone, lead, text };
}

function againstFleet(r: TruckReport, s: Say): Line | null {
  const fleet = r.fleet;
  if (!fleet) return null;
  const avg = fleet.avg.profit;
  const d = r.margin - avg;
  const level = Math.abs(d) < Math.max(1, Math.abs(avg) * 0.02);
  if (s.lang === "fr") {
    const each = avg >= 0 ? `un bénéfice de ${m0(avg)}` : `une perte de ${m0(-avg)}`;
    const rank = fleet.rank ? ` ${r.truck.fleet_no} est ${ordinalFr(fleet.rank)} sur ${fleet.trucks}.` : "";
    const text = `Les ${fleet.trucks} camions de la flotte ont fait en moyenne ${each} chacun sur cette période.${rank}`;
    if (level) return { key: "fleet", tone: "info", lead: "Dans la moyenne de la flotte.", text };
    return { key: "fleet", tone: d > 0 ? "pos" : "bad", lead: `${m0(Math.abs(d))} ${d > 0 ? "au-dessus" : "en dessous"} de la moyenne de la flotte.`, text };
  }
  const each = avg >= 0 ? `a profit of ${m0(avg)}` : `a loss of ${m0(-avg)}`;
  const rank = fleet.rank ? ` ${r.truck.fleet_no} ranks ${ordinal(fleet.rank)} of ${fleet.trucks}.` : "";
  const text = `The fleet's ${fleet.trucks} trucks averaged ${each} each in this period.${rank}`;
  if (level) return { key: "fleet", tone: "info", lead: "In line with the fleet average.", text };
  return { key: "fleet", tone: d > 0 ? "pos" : "bad", lead: `${m0(Math.abs(d))} ${d > 0 ? "above" : "below"} the fleet average.`, text };
}

function emptyReturns(r: TruckReport, s: Say): Line | null {
  if (r.emptyReturnExpenses <= 0 || r.tripExpenses <= 0) return null;
  const share = pct(r.emptyReturnExpenses, r.tripExpenses);
  return s.lang === "fr"
    ? {
        key: "empty",
        tone: "info",
        lead: `Les retours à vide ont coûté ${m0(r.emptyReturnExpenses)}.`,
        text: `Soit ${pc(s, share)} de ses coûts de voyage, dépensés sur des trajets retour sans chargement.`,
      }
    : {
        key: "empty",
        tone: "info",
        lead: `Driving back empty cost ${m0(r.emptyReturnExpenses)}.`,
        text: `That's ${share}% of its trip costs, spent on return legs with no load.`,
      };
}

function purchaseCosts(r: TruckReport, s: Say): Line | null {
  if (r.capitalExpenses <= 0) return null;
  if (s.lang === "fr") {
    return {
      key: "capital",
      tone: "info",
      lead: `${m0(r.capitalExpenses)} dépensés pour acheter le camion ne sont pas comptés ici.`,
      text: "L'achat d'un camion est un investissement, pas une charge de la période. Il est suivi plus bas, sous «\u00a0Retour sur investissement\u00a0».",
    };
  }
  return {
    key: "capital",
    tone: "info",
    lead: `${m0(r.capitalExpenses)} spent buying the truck isn't counted here.`,
    text: s.print
      ? "Buying a truck is an investment rather than a cost of one period. It's tracked under Payback below."
      : "Buying a truck is an investment rather than a cost of one period. It's tracked under “Has this truck paid for itself?” below.",
  };
}

// The trips that cost more than they earned, worst first. Only when some
// trips made money too: if every trip lost, the result line already says so.
function lossTrips(r: TruckReport, s: Say): Line | null {
  const lost = r.trips
    .filter((t) => Number(t.margin_usd || 0) <= -0.5)
    .sort((a, b) => Number(a.margin_usd) - Number(b.margin_usd));
  const counted = r.trips.length;
  if (!lost.length || lost.length === counted) return null;
  const named = lost.slice(0, 3).map((t) => `${t.trip_no} (${m0(-Number(t.margin_usd))})`);
  const more = lost.length - named.length;
  if (s.lang === "fr") {
    const list = more > 0 ? `${named.join(", ")} et ${nb(more, "autre", "autres")}` : andList(s, named);
    return {
      key: "loss-trips",
      tone: "bad",
      lead: `${lost.length} ${lost.length === 1 ? "voyage" : "voyages"} sur ${counted} ${lost.length === 1 ? "a" : "ont"} perdu de l'argent.`,
      text: `${list}.`,
    };
  }
  const list = more > 0 ? `${named.join(", ")} and ${plural(more, "other")}` : andList(s, named);
  return {
    key: "loss-trips",
    tone: "bad",
    lead: `${lost.length} of ${counted} trips lost money.`,
    text: s.print ? `${cap(list)}.` : `${cap(list)}. They're marked in the trips list below.`,
  };
}

// What the period's trips earned, against what's been collected of it:
// the overdue money first, then what hasn't been invoiced.
function paidLine(r: TruckReport, s: Say): Line | null {
  const c = collectionFigures(r);
  if (c.revenue <= 0) return null;
  const fr = s.lang === "fr";
  if (c.collected >= c.revenue - 0.5) {
    return fr
      ? { key: "paid", tone: "pos", lead: "Tout a été encaissé.", text: "Chaque dollar rapporté par ces voyages a été payé." }
      : { key: "paid", tone: "pos", lead: "All of it has been collected.", text: `Every dollar these trips earned has been paid.` };
  }
  const so = fr
    ? `${pc(s, pct(c.collected, c.revenue))} des recettes encaissées à ce jour (${m0(c.collected)} sur ${m0(c.revenue)}).`
    : `${pct(c.collected, c.revenue)}% of what it earned has been collected so far (${m0(c.collected)} of ${m0(c.revenue)}).`;
  if (c.overdue >= 0.5) {
    const more = c.notInvoicedDelivered >= 0.5
      ? fr
        ? ` Et ${m0(c.notInvoicedDelivered)} de voyages livrés ne sont pas encore facturés.`
        : ` Another ${m0(c.notInvoicedDelivered)} from delivered trips hasn't been invoiced yet.`
      : "";
    return { key: "paid", tone: "bad", lead: fr ? `${m0(c.overdue)} en retard de paiement.` : `${m0(c.overdue)} is overdue.`, text: so + more };
  }
  if (c.notInvoicedDelivered >= 0.5) {
    return {
      key: "paid",
      tone: "info",
      lead: fr
        ? `${m0(c.notInvoicedDelivered)} de voyages livrés pas encore facturés.`
        : `${m0(c.notInvoicedDelivered)} from delivered trips hasn't been invoiced yet.`,
      text: so,
    };
  }
  return null;
}

// `previousLabel` names the comparison period ("1–17 Oct"), when there is
// one, in the language the lines are said in.
export function plainWords(r: TruckReport, previousLabel: string | null, say: Say = SCREEN): Line[] {
  // With nothing recorded there's nothing to compare: say so, and stop.
  if (isEmpty(r)) return [result(r, say), purchaseCosts(r, say)].filter((l): l is Line => !!l);
  return [
    result(r, say),
    biggestCost(r, say),
    lossTrips(r, say),
    paidLine(r, say),
    againstBefore(r, previousLabel, say),
    againstFleet(r, say),
    emptyReturns(r, say),
    purchaseCosts(r, say),
  ].filter((l): l is Line => !!l);
}
