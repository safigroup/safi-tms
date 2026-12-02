import { m0, m2 } from "@/lib/format";
import type { CompareMoney, CompareReport, CompareTruck } from "@/lib/types";
import { nb, pc, SCREEN, type Line, type Say } from "./summary";

// The fleet, routes and customers in plain words: a few sentences each,
// worked out by fixed rules from the comparison's own figures, so every
// sentence can be traced to a number in the table below it. The trucks'
// sentences are also printed, in English or French (the fleet report).

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const pct = (part: number, whole: number) => Math.round((part / whole) * 100);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

// "A", "A and B", "A, B and C", "A, B, C and 2 others".
function names(xs: string[], max = 3, s: Say = SCREEN) {
  const and = s.lang === "fr" ? "et" : "and";
  if (xs.length <= max) return xs.length > 1 ? `${xs.slice(0, -1).join(", ")} ${and} ${xs.at(-1)}` : xs[0] ?? "";
  const more = xs.length - max;
  return `${xs.slice(0, max).join(", ")} ${and} ${s.lang === "fr" ? nb(more, "autre", "autres") : plural(more, "other")}`;
}

// What the period earned, against what's been collected of it.
function collectedLine(rows: CompareMoney[], s: Say = SCREEN): Line | null {
  const revenue = sum(rows, (r) => r.revenue);
  if (revenue <= 0) return null;
  const collected = sum(rows, (r) => r.collected);
  const overdue = sum(rows, (r) => r.overdue);
  const notInvoiced = sum(rows, (r) => Math.max(0, r.revenue - r.invoiced));
  const fr = s.lang === "fr";
  if (collected >= revenue - 0.5) {
    return fr
      ? { key: "collected", tone: "pos", lead: "Tout a été encaissé.", text: `Les ${m0(revenue)} rapportés ont été payés en totalité.` }
      : { key: "collected", tone: "pos", lead: "All of it has been collected.", text: `Every dollar of the ${m0(revenue)} earned has been paid.` };
  }
  const share = pct(collected, revenue);
  const so = fr
    ? `${pc(s, share)} des ${m0(revenue)} rapportés ont été encaissés à ce jour.`
    : `${share}% of the ${m0(revenue)} earned has been collected so far.`;
  if (overdue >= 0.5) {
    const more = notInvoiced >= 0.5
      ? fr ? ` Et ${m0(notInvoiced)} ne sont pas encore facturés.` : ` Another ${m0(notInvoiced)} hasn't been invoiced yet.`
      : "";
    return { key: "collected", tone: "bad", lead: fr ? `${m0(overdue)} en retard de paiement.` : `${m0(overdue)} is overdue.`, text: so + more };
  }
  if (notInvoiced >= 0.5) {
    return { key: "collected", tone: "info", lead: fr ? `${m0(notInvoiced)} rapportés, pas encore facturés.` : `${m0(notInvoiced)} earned hasn't been invoiced yet.`, text: so };
  }
  return fr
    ? { key: "collected", tone: "info", lead: `${pc(s, share)} encaissés à ce jour.`, text: "Le reste est facturé et pas encore échu." }
    : { key: "collected", tone: "info", lead: `${share}% collected so far.`, text: "The rest is invoiced and not due yet." };
}

export function truckWords(c: CompareReport, s: Say = SCREEN): Line[] {
  const rows = c.trucks;
  const fr = s.lang === "fr";
  if (!rows.length) {
    return [fr
      ? { key: "none", tone: "info", lead: "Aucun camion à comparer.", text: "Ajoutez des camions dans Admin → Fleet." }
      : { key: "none", tone: "info", lead: "No trucks to compare yet.", text: "Add trucks under Admin → Fleet." }];
  }
  const lines: Line[] = [];
  const revenue = sum(rows, (r) => r.revenue);
  const costs = sum(rows, (r) => r.tripCosts + r.owningCosts);
  const profit = revenue - costs;
  const trips = sum(rows, (r) => r.trips);
  const fleet = plural(rows.length, "truck");
  const nTrips = (n: number) => (fr ? nb(n, "voyage", "voyages") : plural(n, "trip"));
  // "Le camion a" / "Les 8 camions ont".
  const fleetFr = rows.length === 1 ? "Le camion a" : `Les ${rows.length} camions ont`;

  if (revenue <= 0) {
    lines.push(fr
      ? { key: "result", tone: "info", lead: "Aucune recette sur cette période.", text: costs > 0 ? `${fleetFr} tout de même coûté ${m0(costs)}.` : "Aucun voyage chargé et aucun coût saisi." }
      : { key: "result", tone: "info", lead: "Nothing earned in this period.", text: costs > 0 ? `The ${fleet} cost ${m0(costs)} to run and own.` : "No trips were loaded and no costs were logged." });
  } else if (profit >= 0) {
    const cents = pct(profit, revenue);
    lines.push({
      key: "result",
      tone: "pos",
      lead: fr ? `La flotte a gardé ${nb(cents, "cent", "cents")} sur chaque dollar gagné.` : `The fleet kept ${plural(cents, "cent")} of every dollar it earned.`,
      text: fr
        ? `${fleetFr} rapporté ${m0(revenue)} sur ${nTrips(trips)} pour un coût de ${m0(costs)}, soit un reste de ${m0(profit)}.`
        : `${fleet[0].toUpperCase() + fleet.slice(1)} earned ${m0(revenue)} from ${plural(trips, "trip")} and cost ${m0(costs)} to run and own, leaving ${m0(profit)}.`,
    });
  } else {
    lines.push({
      key: "result",
      tone: "bad",
      lead: fr ? `La flotte a dépensé ${m2(costs / revenue)} pour chaque dollar gagné.` : `The fleet spent ${m2(costs / revenue)} for every dollar it earned.`,
      text: fr
        ? `${fleetFr} rapporté ${m0(revenue)} sur ${nTrips(trips)} pour un coût de ${m0(costs)}, soit une perte de ${m0(-profit)}.`
        : `${fleet[0].toUpperCase() + fleet.slice(1)} earned ${m0(revenue)} from ${plural(trips, "trip")} but cost ${m0(costs)} to run and own, a loss of ${m0(-profit)}.`,
    });
  }

  // Best and worst among the trucks that did anything.
  const working = rows.filter((r) => r.trips > 0 || r.owningCosts > 0).sort((a, b) => b.profit - a.profit);
  const said = (r: CompareTruck) => {
    const cost = m0(r.tripCosts + r.owningCosts);
    if (fr) return r.revenue > 0 ? `Il a rapporté ${m0(r.revenue)} sur ${nTrips(r.trips)} et a coûté ${cost}.` : `Il n'a rien rapporté et a coûté ${cost}.`;
    return r.revenue > 0 ? `It earned ${m0(r.revenue)} from ${plural(r.trips, "trip")} and cost ${cost}.` : `It earned nothing and cost ${cost}.`;
  };
  if (working.length >= 2) {
    const best = working[0];
    const worst = working.at(-1)!;
    if (best.profit > 0.5) {
      lines.push({
        key: "best",
        tone: "pos",
        lead: fr ? `${best.truck.fleet_no} a le plus gagné : ${m0(best.profit)}.` : `${best.truck.fleet_no} made the most: ${m0(best.profit)}.`,
        text: fr
          ? `Soit ${pc(s, pct(best.profit, best.revenue))} de ses recettes, sur ${nTrips(best.trips)}.`
          : `That's ${pct(best.profit, best.revenue)}% of its revenue, from ${plural(best.trips, "trip")}.`,
      });
    }
    const lost = worst.profit <= -0.5;
    lines.push({
      key: "worst",
      tone: lost ? "bad" : "info",
      lead: lost
        ? fr ? `${worst.truck.fleet_no} a perdu ${m0(-worst.profit)}.` : `${worst.truck.fleet_no} lost ${m0(-worst.profit)}.`
        : fr ? `${worst.truck.fleet_no} a le moins gagné : ${m0(worst.profit)}.` : `${worst.truck.fleet_no} made the least: ${m0(worst.profit)}.`,
      text: said(worst),
    });
  }

  const idle = rows.filter((r) => r.truck.is_active && r.trips === 0);
  if (idle.length) {
    const owning = sum(idle, (r) => r.owningCosts);
    const one = idle.length === 1;
    const list = one ? "" : `${names(idle.map((r) => r.truck.fleet_no), 4, s)}. `;
    lines.push({
      key: "idle",
      tone: owning > 0.5 ? "bad" : "info",
      lead: fr
        ? `${one ? `${idle[0].truck.fleet_no} n'a` : `${idle.length} camions n'ont`} fait aucun voyage.`
        : `${one ? `${idle[0].truck.fleet_no} had` : `${idle.length} trucks had`} no trips.`,
      text: list + (fr
        ? owning > 0.5 ? `${one ? "Il a" : "Ils ont"} tout de même coûté ${m0(owning)}.` : `Rien n'a été saisi pour ${one ? "lui" : "eux"} non plus.`
        : owning > 0.5 ? `${one ? "It" : "They"} still cost ${m0(owning)} to own.` : `Nothing was logged against ${one ? "it" : "them"} either.`),
    });
  }

  const timed = rows.filter((r) => r.days && r.days > 0 && r.daysOnTrip !== null).map((r) => ({ r, share: r.daysOnTrip! / r.days! }));
  if (timed.length >= 2) {
    timed.sort((a, b) => b.share - a.share);
    const avg = Math.round((sum(timed, (x) => x.share) / timed.length) * 100);
    const at = (x: (typeof timed)[number]) => `${x.r.truck.fleet_no} (${pc(s, Math.round(x.share * 100))})`;
    lines.push({
      key: "days",
      tone: "info",
      lead: fr ? `En moyenne, un camion était chargé ${pc(s, avg)} des jours.` : `On average a truck had a load on ${avg}% of days.`,
      text: fr ? `Le plus occupé : ${at(timed[0])}. Le moins : ${at(timed.at(-1)!)}.` : `Busiest: ${at(timed[0])}. Least: ${at(timed.at(-1)!)}.`,
    });
  }

  const collected = collectedLine(rows, s);
  if (collected) lines.push(collected);
  if (c.tripsWithoutTruck) {
    const n = c.tripsWithoutTruck;
    const one = n === 1;
    lines.push({
      key: "no-truck",
      tone: "info",
      lead: fr ? `${nTrips(n)} sans camion attribué.` : `${plural(n, "trip")} ${one ? "has" : "have"} no truck assigned.`,
      text: fr
        ? one ? "Il n'est pas compté dans ce rapport." : "Ils ne sont pas comptés dans ce rapport."
        : s.print
          ? `${one ? "It isn't" : "They aren't"} counted in this report.`
          : `${one ? "It counts" : "They count"} under routes and customers, but not here.`,
    });
  }
  return lines;
}

export function routeWords(c: CompareReport, s: Say = SCREEN): Line[] {
  const fr = s.lang === "fr";
  const rows = c.routes.filter((r) => r.trips > 0);
  if (!rows.length) {
    return [fr
      ? { key: "none", tone: "info", lead: "Aucun voyage sur cette période.", text: "Les itinéraires apparaissent ici une fois leurs voyages chargés." }
      : { key: "none", tone: "info", lead: "No trips in this period.", text: "Routes show up here once trips on them are loaded." }];
  }
  const lines: Line[] = [];
  const nTrips = (n: number) => (fr ? nb(n, "voyage", "voyages") : plural(n, "trip"));
  const perTrip = (r: (typeof rows)[number]) => (r.revenue - r.tripCosts) / r.trips;
  const ranked = [...rows].sort((a, b) => perTrip(b) - perTrip(a));
  const best = ranked[0];
  const kept = (r: (typeof rows)[number]) => {
    if (r.revenue <= 0) return "";
    const p = pct(r.revenue - r.tripCosts, r.revenue);
    return fr ? ` ${pc(s, p)} de ses recettes sont restés après les coûts de voyage.` : ` ${p}% of its revenue was left after trip costs.`;
  };
  const from = (r: (typeof rows)[number]) => (fr ? `Sur ${nTrips(r.trips)}.` : `From ${plural(r.trips, "trip")}.`);
  lines.push(perTrip(best) >= 0
    ? { key: "best", tone: "pos", lead: fr ? `${best.name} a laissé le plus par voyage : ${m0(perTrip(best))}.` : `${best.name} left the most per trip: ${m0(perTrip(best))}.`, text: `${from(best)}${kept(best)}` }
    : fr
      ? { key: "best", tone: "bad", lead: "Tous les itinéraires ont perdu de l'argent sur leurs voyages.", text: `Le meilleur, ${best.name}, a perdu ${m0(-perTrip(best))} par voyage.` }
      : { key: "best", tone: "bad", lead: `Every route lost money on its trips.`, text: `The best, ${best.name}, lost ${m0(-perTrip(best))} a trip.` });
  if (ranked.length >= 2) {
    const worst = ranked.at(-1)!;
    if (perTrip(worst) < 0 && perTrip(best) >= 0) {
      lines.push(fr
        ? { key: "worst", tone: "bad", lead: `${worst.name} a perdu de l'argent : ${m0(-perTrip(worst))} par voyage.`, text: `Sur ${nTrips(worst.trips)} : ses coûts de voyage ont dépassé ses recettes.` }
        : { key: "worst", tone: "bad", lead: `${worst.name} lost money: ${m0(-perTrip(worst))} a trip.`, text: `From ${plural(worst.trips, "trip")}: its trip costs came to more than it earned.` });
    } else if (perTrip(worst) >= 0) {
      lines.push({
        key: "worst",
        tone: "info",
        lead: fr ? `${worst.name} a laissé le moins par voyage : ${m0(perTrip(worst))}.` : `${worst.name} left the least per trip: ${m0(perTrip(worst))}.`,
        text: `${from(worst)}${kept(worst)}`,
      });
    }
  }
  const late = rows.filter((r) => r.late > 0).sort((a, b) => b.late / b.trips - a.late / a.trips)[0];
  if (late) {
    lines.push(fr
      ? {
          key: "late",
          tone: "bad",
          lead: `${late.late} ${late.late === 1 ? "voyage" : "voyages"} sur ${late.trips} en retard sur ${late.name}.`,
          text: late.targetDays
            ? `Son objectif est de ${nb(late.targetDays, "jour", "jours")}${late.avgDays !== null ? ` ; les voyages livrés ont pris ${late.avgDays.toFixed(1)} jours en moyenne` : ""}.`
            : "En retard par rapport à l'objectif de l'itinéraire.",
        }
      : {
          key: "late",
          tone: "bad",
          lead: `${late.late} of ${late.trips} trips on ${late.name} ran late.`,
          text: late.targetDays
            ? `Its target is ${plural(late.targetDays, "day")}${late.avgDays !== null ? `; delivered trips took ${late.avgDays.toFixed(1)} days on average` : ""}.`
            : "Late against the route's target.",
        });
  }
  const unknown = rows.filter((r) => r.km === null);
  if (unknown.length) {
    const one = unknown.length === 1;
    lines.push(fr
      ? { key: "no-km", tone: "info", lead: `${one ? `${unknown[0].name} n'a` : `${unknown.length} itinéraires n'ont`} pas de distance.`, text: "À renseigner dans Admin → Routes pour voir ce que rapporte chaque itinéraire au km." }
      : { key: "no-km", tone: "info", lead: `${one ? `${unknown[0].name} has` : `${unknown.length} routes have`} no distance set.`, text: "Set it under Admin → Routes to see what each route earns per km." });
  }
  return lines;
}

export function customerWords(c: CompareReport, s: Say = SCREEN): Line[] {
  const fr = s.lang === "fr";
  const rows = c.customers.filter((r) => r.trips > 0);
  if (!rows.length) {
    return [fr
      ? { key: "none", tone: "info", lead: "Aucun voyage sur cette période.", text: "Les clients apparaissent ici une fois leurs voyages chargés." }
      : { key: "none", tone: "info", lead: "No trips in this period.", text: "Customers show up here once their trips are loaded." }];
  }
  const lines: Line[] = [];
  const nTrips = (n: number) => (fr ? nb(n, "voyage", "voyages") : plural(n, "trip"));
  const revenue = sum(rows, (r) => r.revenue);
  if (revenue > 0) {
    const top = [...rows].sort((a, b) => b.revenue - a.revenue)[0];
    const share = pct(top.revenue, revenue);
    const half = rows.length > 1 && share > 50;
    lines.push(fr
      ? {
          key: "top",
          tone: "info",
          lead: rows.length === 1 ? `Toutes les recettes viennent de ${top.name}.` : `${top.name} a apporté ${pc(s, share)} des recettes.`,
          text: `${m0(top.revenue)} sur ${nTrips(top.trips)}.${half ? " Plus de la moitié de l'activité repose sur ce seul client." : ""}`,
        }
      : {
          key: "top",
          tone: "info",
          lead: rows.length === 1 ? `All the revenue came from ${top.name}.` : `${top.name} brought in ${share}% of revenue.`,
          text: `${m0(top.revenue)} from ${plural(top.trips, "trip")}.${half ? " More than half the business rests on this one customer." : ""}`,
        });
  }
  const owing = rows.filter((r) => r.overdue >= 0.5).sort((a, b) => b.overdue - a.overdue);
  if (owing.length) {
    const total = sum(owing, (r) => r.overdue);
    lines.push(fr
      ? {
          key: "overdue",
          tone: "bad",
          lead: `${owing[0].name} a le plus gros retard de paiement : ${m0(owing[0].overdue)}.`,
          text: owing.length > 1 ? `${m0(total)} en retard de paiement chez ${owing.length} clients.` : "À relancer dans Billing.",
        }
      : {
          key: "overdue",
          tone: "bad",
          lead: `${owing[0].name} owes the most overdue: ${m0(owing[0].overdue)}.`,
          text: owing.length > 1 ? `${m0(total)} is overdue across ${plural(owing.length, "customer")}.` : "Chase it under Billing.",
        });
  }
  const earning = rows.filter((r) => r.revenue > 0);
  if (earning.length >= 2) {
    const low = [...earning].sort((a, b) => (a.revenue - a.tripCosts) / a.revenue - (b.revenue - b.tripCosts) / b.revenue)[0];
    const cents = pct(low.revenue - low.tripCosts, low.revenue);
    lines.push(cents < 0
      ? fr
        ? { key: "low", tone: "bad", lead: `Les voyages pour ${low.name} ont perdu de l'argent.`, text: `Ils ont coûté ${m0(low.tripCosts)} pour ${m0(low.revenue)} rapportés.` }
        : { key: "low", tone: "bad", lead: `Trips for ${low.name} lost money.`, text: `They cost ${m0(low.tripCosts)} against ${m0(low.revenue)} earned.` }
      : fr
        ? { key: "low", tone: "info", lead: `Les voyages pour ${low.name} ont laissé le moins : ${nb(cents, "cent", "cents")} par dollar.`, text: `Après les coûts de voyage, sur ${nTrips(low.trips)}.` }
        : { key: "low", tone: "info", lead: `Trips for ${low.name} kept the least: ${plural(cents, "cent")} of each dollar.`, text: `After trip costs, from ${plural(low.trips, "trip")}.` });
  }
  // Overdue money is already named above; otherwise say how much is in.
  const collected = collectedLine(rows, s);
  if (collected && !(owing.length && collected.tone === "bad")) lines.push(collected);
  return lines;
}
