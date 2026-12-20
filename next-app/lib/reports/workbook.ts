import "server-only";
import writeXlsxFile, { type Cell, type Row } from "write-excel-file/node";
import { dayIn, earnedUsd } from "@/lib/format";
import { catLabel, printDate, printSpan, statusLabel, t as label, type PrintLang } from "@/lib/print/translations";
import { CAPITAL_CATEGORIES, NON_CASH_CATEGORIES } from "@/lib/trucks/costs";
import { costsByLeg, legTitle } from "@/lib/trips/legs";
import { collectionFigures, tripDays, unitFigures } from "./detail";
import type { CompareCost, CompareTrip } from "./compare";
import type { CompareReport, TripEvent, TruckReport, TruckReportTrip } from "@/lib/types";

// The Reports page's period as an Excel workbook: every truck, route and
// customer side by side (lib/reports/compare.ts, the figures on screen),
// then every trip and every truck cost behind them. From one truck's
// report, the same sheets for that truck alone, with its report page as
// numbers first (Summary) and every trip's ledger (Trip ledgers). English
// or French.
//
// The three report sheets open with a title and the period, and keep their
// sums live: each row's profit or left over and the total row are
// formulas, so a figure corrected in the sheet carries through. Trips and
// Truck costs are plain tables from row 1, for filters and pivot tables.

const WORDS = {
  en: {
    reports: "Reports",
    period: "Period",
    allTime: "All time",
    usd: "Amounts in USD. Trips count in the period they loaded; truck costs on the day they were incurred. Profit leaves out buying a truck (purchase, clearing, registration).",
    missing: "Invoiced and collected leave out invoices in these currencies (no exchange rate on file):",
    salariesHidden: "Driver salaries are left out: only owners, admins and finance see them.",
    noTruck: (n: number) => `${n} ${n === 1 ? "trip has" : "trips have"} no truck: in Routes, Customers and Trips, not in Trucks.`,
    sheets: { trucks: "Trucks", routes: "Routes", customers: "Customers", trips: "Trips", costs: "Truck costs" },
    total: "Total",
    yes: "Yes",
    no: "No",
    blankKm: "A blank km: a route has no distance set (Admin → Routes).",
    trucks: ["Truck", "Plate", "Current trailer", "In service", "Trips", "Km", "Earned", "Trip costs", "Owning costs", "Profit", "Profit per km", "Days with a load", "Days in period", "Invoiced", "Collected", "Overdue", "Trips with no costs", "Trips with no revenue", "Trips on the road"],
    routes: ["Route", "From", "To", "Km one way", "Trips", "Trucks", "Earned", "Trip costs", "Left over", "Left over per trip", "Days a trip", "Target days", "Late trips", "Invoiced", "Collected", "Overdue"],
    customers: ["Customer", "Trips", "Earned", "Trip costs", "Left over", "Invoiced", "Not invoiced", "Collected", "Unpaid", "Overdue", "Late trips"],
    trips: ["Trip", "Loaded", "Delivered", "Status", "Truck", "Plate", "Trailer", "Driver", "Customer", "Route", "From", "To", "Km", "Days", "Late", "Earned", "Trip costs", "Left over", "Invoiced", "Collected", "Overdue", "Fuel", "Fuel litres", "Driving back empty", "Of which extra charges"],
    costs: ["Date", "Truck", "Plate", "Type", "Description", "Currency", "Amount", "USD", "Buying the truck", "Book entry, no cash"],
  },
  fr: {
    reports: "Rapports",
    period: "Période",
    allTime: "Depuis le début",
    usd: "Montants en USD. Un voyage compte dans la période de son chargement ; un coût camion à sa date. Le bénéfice ne compte pas l'achat des camions (achat, dédouanement, immatriculation).",
    missing: "Facturé et encaissé ne comptent pas les factures dans ces devises (aucun taux de change enregistré) :",
    salariesHidden: "Les salaires des chauffeurs ne sont pas comptés : seuls les propriétaires, les administrateurs et la finance les voient.",
    noTruck: (n: number) => `${n} ${n <= 1 ? "voyage n'a" : "voyages n'ont"} pas de camion : dans Itinéraires, Clients et Voyages, pas dans Camions.`,
    sheets: { trucks: "Camions", routes: "Itinéraires", customers: "Clients", trips: "Voyages", costs: "Coûts camions" },
    total: "Total",
    yes: "Oui",
    no: "Non",
    blankKm: "Km vide : un itinéraire sans distance (Admin → Routes).",
    trucks: ["Camion", "Immatriculation", "Remorque actuelle", "En service", "Voyages", "Km", "Recettes", "Coûts des voyages", "Coûts du camion", "Bénéfice", "Bénéfice par km", "Jours chargés", "Jours de la période", "Facturé", "Encaissé", "En retard", "Voyages sans coûts", "Voyages sans recette", "Voyages en route"],
    routes: ["Itinéraire", "Départ", "Arrivée", "Km (aller)", "Voyages", "Camions", "Recettes", "Coûts des voyages", "Reste", "Reste par voyage", "Jours par voyage", "Objectif (jours)", "Voyages en retard", "Facturé", "Encaissé", "En retard"],
    customers: ["Client", "Voyages", "Recettes", "Coûts des voyages", "Reste", "Facturé", "Non facturé", "Encaissé", "Impayé", "En retard", "Voyages en retard"],
    trips: ["Voyage", "Chargé le", "Livré le", "Statut", "Camion", "Immatriculation", "Remorque", "Chauffeur", "Client", "Itinéraire", "Départ", "Arrivée", "Km", "Jours", "En retard", "Recettes", "Coûts des voyages", "Reste", "Facturé", "Encaissé", "En retard (montant)", "Carburant", "Litres de carburant", "Retour à vide", "Dont frais supplémentaires"],
    costs: ["Date", "Camion", "Immatriculation", "Type", "Libellé", "Devise", "Montant", "USD", "Achat du camion", "Écriture comptable, sans décaissement"],
  },
} as const;

const MONEY = "#,##0.00";
const PLAIN = "#,##0";
const RATE = "#,##0.00";
const HEAD = { fontWeight: "bold" as const, backgroundColor: "#E9EEF5", bottomBorderStyle: "thin" as const, wrap: true };
const TOTAL = { fontWeight: "bold" as const, topBorderStyle: "thin" as const };

const num = (value: number | null | undefined, format = MONEY): Cell => (value === null || value === undefined ? null : { value: Math.round(value * 100) / 100, type: Number, format });
const int = (value: number | null | undefined): Cell => (value === null || value === undefined ? null : { value, type: Number, format: PLAIN });
const txt = (value: string | null | undefined): Cell => (value ? { value } : null);
const formula = (value: string, format = MONEY, total = false): Cell => ({ value, type: "Formula", format, ...(total ? TOTAL : {}) });
// "closed" -> "Closed": status codes read as labels in a cell.
const status = (lang: PrintLang, code: string) => {
  const s = statusLabel(lang, code);
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const day = (iso: string | null | undefined): Cell => {
  if (!iso) return null;
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return { value: new Date(Date.UTC(y, m - 1, d)), type: Date, format: "yyyy-mm-dd" };
};
// A1 references: column `i` (0-based) of row `r` (1-based).
const col = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : col(Math.floor(i / 26) - 1) + col(i % 26));
const at = (i: number, r: number) => `${col(i)}${r}`;
const sumOf = (i: number, first: number, last: number) => (last >= first ? `SUM(${at(i, first)}:${at(i, last)})` : "0");

const headRow = (labels: readonly string[], firstNumber: number): Row =>
  labels.map((value, i) => ({ value, ...HEAD, ...(i >= firstNumber ? { align: "right" as const } : {}) }));

export async function buildReportsWorkbook(input: {
  report: CompareReport;
  trips: CompareTrip[];
  costs: CompareCost[];
  lang: PrintLang;
  company: string;
  timeZone: string;
  // The truck it's narrowed to, if any.
  truck: string | null;
  // That truck's own report for the period (lib/reports/truckReport.ts),
  // for the Summary sheet: the report page's figures as numbers. Loaded
  // with its ledgers, for the Trip ledgers sheet.
  truckReport?: TruckReport | null;
  // Those trips' histories, to place each cost on the route.
  ledgerEvents?: LedgerEvent[];
}): Promise<Buffer> {
  const { report: c, trips, costs, lang, company, timeZone, truck, truckReport, ledgerEvents = [] } = input;
  const w = WORDS[lang];
  const yn = (b: boolean) => (b ? w.yes : w.no);
  const periodText = c.from && c.to
    ? `${printSpan(lang, c.from, c.to)} (${c.from} → ${c.to})`
    : c.from ? `${c.from} →` : c.to ? `→ ${c.to}` : `${w.allTime} (→ ${c.today})`;

  // The top of a report sheet; its table's header is on row 5, data from 6.
  const top = (sheet: string, notes: string[] = []): Row[] => [
    [{ value: `${company} — ${w.reports}: ${sheet}${truck ? ` (${truck})` : ""}`, fontWeight: "bold", fontSize: 13 }],
    [`${w.period}: ${periodText}`],
    [{ value: [w.usd, ...notes, ...(c.salariesHidden ? [w.salariesHidden] : [])].join(" "), fontStyle: "italic" }],
    c.paymentRatesMissing.length ? [{ value: `${w.missing} ${c.paymentRatesMissing.join(", ")}`, textColor: "#B23A26" }] : [],
  ];
  const FIRST = 6;

  // --- Trucks, most profit first, as on screen
  const trucks = [...c.trucks].sort((a, b) => b.profit - a.profit);
  const tLast = FIRST + trucks.length - 1;
  const truckRows: Row[] = [...top(w.sheets.trucks, [w.blankKm]), headRow(w.trucks, 4)];
  trucks.forEach((r, i) => {
    const n = FIRST + i;
    truckRows.push([
      { value: r.truck.fleet_no, fontWeight: "bold" },
      txt(r.truck.horse_reg),
      txt(r.truck.trailer_reg),
      yn(r.truck.is_active),
      int(r.trips),
      r.kmKnown ? int(Math.round(r.km)) : null,
      num(r.revenue),
      num(r.tripCosts),
      num(r.owningCosts),
      formula(`${at(6, n)}-${at(7, n)}-${at(8, n)}`),
      r.kmKnown && r.km > 0 ? formula(`${at(9, n)}/${at(5, n)}`, RATE) : null,
      int(r.daysOnTrip),
      int(r.days),
      num(r.invoiced),
      num(r.collected),
      num(r.overdue),
      int(r.noCosts),
      int(r.noRevenue),
      int(r.running),
    ]);
  });
  truckRows.push([
    { value: w.total, ...TOTAL }, null, null, null,
    ...[4, 5].map((i) => formula(sumOf(i, FIRST, tLast), PLAIN, true)),
    ...[6, 7, 8, 9].map((i) => formula(sumOf(i, FIRST, tLast), MONEY, true)),
    trucks.length && trucks.every((r) => r.kmKnown) ? formula(`IF(${at(5, tLast + 1)}>0,${at(9, tLast + 1)}/${at(5, tLast + 1)},0)`, RATE, true) : null,
    null, null,
    ...[13, 14, 15].map((i) => formula(sumOf(i, FIRST, tLast), MONEY, true)),
    ...[16, 17, 18].map((i) => formula(sumOf(i, FIRST, tLast), PLAIN, true)),
  ]);

  // --- Routes, most left over first
  const routes = c.routes.filter((r) => r.trips > 0).sort((a, b) => (b.revenue - b.tripCosts) - (a.revenue - a.tripCosts));
  const rLast = FIRST + routes.length - 1;
  const routeRows: Row[] = [...top(w.sheets.routes, c.tripsWithoutTruck ? [w.noTruck(c.tripsWithoutTruck)] : []), headRow(w.routes, 3)];
  routes.forEach((r, i) => {
    const n = FIRST + i;
    routeRows.push([
      { value: r.name, fontWeight: "bold" },
      txt(r.origin),
      txt(r.destination),
      int(r.km),
      int(r.trips),
      int(r.trucks),
      num(r.revenue),
      num(r.tripCosts),
      formula(`${at(6, n)}-${at(7, n)}`),
      formula(`IF(${at(4, n)}>0,${at(8, n)}/${at(4, n)},0)`),
      r.avgDays === null ? null : num(r.avgDays, "0.0"),
      int(r.targetDays),
      int(r.late),
      num(r.invoiced),
      num(r.collected),
      num(r.overdue),
    ]);
  });
  routeRows.push([
    { value: w.total, ...TOTAL }, null, null, null,
    formula(sumOf(4, FIRST, rLast), PLAIN, true), null,
    ...[6, 7, 8].map((i) => formula(sumOf(i, FIRST, rLast), MONEY, true)),
    formula(`IF(${at(4, rLast + 1)}>0,${at(8, rLast + 1)}/${at(4, rLast + 1)},0)`, MONEY, true),
    null, null,
    formula(sumOf(12, FIRST, rLast), PLAIN, true),
    ...[13, 14, 15].map((i) => formula(sumOf(i, FIRST, rLast), MONEY, true)),
  ]);

  // --- Customers, most revenue first
  const customers = c.customers.filter((r) => r.trips > 0).sort((a, b) => b.revenue - a.revenue);
  const cLast = FIRST + customers.length - 1;
  const customerRows: Row[] = [...top(w.sheets.customers), headRow(w.customers, 1)];
  customers.forEach((r, i) => {
    const n = FIRST + i;
    customerRows.push([
      { value: r.name, fontWeight: "bold" },
      int(r.trips),
      num(r.revenue),
      num(r.tripCosts),
      formula(`${at(2, n)}-${at(3, n)}`),
      num(r.invoiced),
      formula(`MAX(0,${at(2, n)}-${at(5, n)})`),
      num(r.collected),
      formula(`MAX(0,${at(5, n)}-${at(7, n)})`),
      num(r.overdue),
      int(r.late),
    ]);
  });
  customerRows.push([
    { value: w.total, ...TOTAL },
    formula(sumOf(1, FIRST, cLast), PLAIN, true),
    ...[2, 3, 4, 5, 6, 7, 8, 9].map((i) => formula(sumOf(i, FIRST, cLast), MONEY, true)),
    formula(sumOf(10, FIRST, cLast), PLAIN, true),
  ]);

  // --- Trips, in the order they loaded
  const deliveredOn = dayIn(timeZone);
  const tripRows: Row[] = [headRow(w.trips, 12)];
  [...trips]
    .sort((a, b) => a.actual_load_date.localeCompare(b.actual_load_date) || a.trip_no.localeCompare(b.trip_no))
    .forEach((t, i) => {
      const n = 2 + i;
      const { days } = tripDays(t);
      tripRows.push([
        { value: t.trip_no, fontWeight: "bold" },
        day(t.actual_load_date),
        day(t.actual_delivery_at ? deliveredOn(t.actual_delivery_at) : null),
        txt(status(lang, t.status)),
        txt(t.fleet_no),
        txt(t.horse_reg),
        txt(t.trailer_reg),
        txt(t.driver),
        txt(t.customer),
        txt(t.route),
        txt(t.origin),
        txt(t.destination),
        int(t.km),
        int(days),
        yn(!!t.over_target),
        // Earned: the freight plus agreed extra charges (the last column).
        num(earnedUsd(t)),
        num(Number(t.cost_usd || 0)),
        formula(`${at(15, n)}-${at(16, n)}`),
        num(t.invoiced),
        num(t.collected),
        num(t.overdue),
        num(t.fuel_usd),
        t.fuel_liters > 0 ? num(t.fuel_liters, "#,##0") : null,
        num(t.empty_return_usd),
        num(Number(t.extras_usd || 0)),
      ]);
    });

  // --- Truck costs, by date; buying the truck marked, not left out
  const plate = new Map(c.trucks.map((r) => [r.truck.id, r.truck]));
  const costRows: Row[] = [headRow(w.costs, 6)];
  [...costs]
    .sort((a, b) => a.incurred_on.localeCompare(b.incurred_on) || a.id.localeCompare(b.id))
    .forEach((k) => {
      const t = plate.get(k.truck_id);
      costRows.push([
        day(k.incurred_on),
        txt(t?.fleet_no),
        txt(t?.horse_reg),
        txt(catLabel(lang, k.category)),
        txt(k.description),
        txt(k.currency),
        num(Number(k.amount)),
        num(Number(k.amount_usd)),
        yn(CAPITAL_CATEGORIES.has(k.category)),
        yn(NON_CASH_CATEGORIES.has(k.category)),
      ]);
    });

  const widths = (n: number[]) => n.map((width) => ({ width }));
  const summary = truckReport ? summarySheet(truckReport, lang, company, periodText, c.today, truckReport.salariesHidden ? w.salariesHidden : null) : null;
  const ledgers = truckReport ? ledgerSheet(truckReport.trips, ledgerEvents, lang, timeZone, `${company} — ${LEDGER[lang].title(truck ?? "")}`, `${w.period}: ${periodText}`) : null;
  return writeXlsxFile([
    ...(summary ? [{ sheet: SUMMARY[lang].sheet, data: summary, columns: widths([40, 16, 14, 12, 14]), stickyRowsCount: 0 }] : []),
    { sheet: w.sheets.trucks, data: truckRows, columns: widths([12, 13, 16, 10, 8, 10, 13, 13, 13, 13, 11, 11, 11, 13, 13, 13, 11, 11, 11]), stickyRowsCount: 5, stickyColumnsCount: 1 },
    { sheet: w.sheets.routes, data: routeRows, columns: widths([30, 22, 22, 10, 8, 8, 13, 13, 13, 13, 10, 10, 10, 13, 13, 13]), stickyRowsCount: 5, stickyColumnsCount: 1 },
    { sheet: w.sheets.customers, data: customerRows, columns: widths([34, 8, 13, 13, 13, 13, 13, 13, 13, 13, 10]), stickyRowsCount: 5, stickyColumnsCount: 1 },
    { sheet: w.sheets.trips, data: tripRows, columns: widths([16, 11, 11, 16, 9, 11, 12, 20, 30, 28, 20, 20, 9, 7, 8, 12, 12, 12, 12, 12, 12, 12, 11, 12, 13]), stickyRowsCount: 1, stickyColumnsCount: 1 },
    ...(ledgers ? [{ sheet: LEDGER[lang].sheet, data: ledgers, columns: widths([16, 11, 18, 40, 18, 30, 13, 9, 14, 13, 10, 14]), stickyRowsCount: 5, stickyColumnsCount: 1 }] : []),
    { sheet: w.sheets.costs, data: costRows, columns: widths([11, 9, 11, 16, 40, 9, 15, 13, 10, 14]), stickyRowsCount: 1 },
  ]).toBuffer();
}

// The Summary sheet of one truck's workbook: what its report page shows,
// as numbers -- the result, the average trip, each km, fuel, days with a
// load, where the money went, and the payback. Figures are the page's own
// (lib/reports/detail.ts); profit and the totals are formulas.
const SUMMARY = {
  en: {
    sheet: "Summary",
    title: (truck: string) => `Truck report: ${truck}`,
    result: "Result",
    earned: "Earned",
    tripCosts: "Trip costs",
    owningCosts: "Owning costs (buying the truck left out)",
    profit: "Profit",
    profitShare: "Profit, share of earned",
    collected: "Collected",
    overdue: "Overdue",
    notInvoiced: "Not invoiced yet",
    perTrip: (n: number) => `The average trip (${n} ${n === 1 ? "trip" : "trips"})`,
    tripLeft: "Left after trip costs",
    tripProfit: "Profit, with its share of owning costs",
    perKm: (km: number) => `Each kilometre (${km.toLocaleString("en-US")} km)`,
    returnKm: "Of which driven back empty (km)",
    kmCosts: "Costs per km (trip and owning)",
    kmTripCosts: "Trip costs per km",
    kmProfit: "Profit per km",
    kmLeft: "Left after trip costs, per km",
    leftOut: "Trips left out: no route distance",
    fuel: (n: number) => `Fuel (${n} ${n === 1 ? "trip" : "trips"} with litres for all their fuel)`,
    kmPerL: "Km per litre",
    lPer100: "Litres per 100 km",
    fuelPerKm: "Fuel per km",
    fuelLeftOut: "Trips left out: fuel without litres",
    days: (from: string, to: string) => `Days (${from} → ${to})`,
    daysTotal: "Days counted",
    daysLoaded: "Days with a load",
    daysShare: "Share of days with a load",
    avgTrip: "Average trip, days (delivered trips)",
    late: "Late trips",
    profitDay: "Profit per day",
    byType: "Trip costs by type",
    owningByType: "Owning costs by type",
    type: "Type",
    usd: "USD",
    ofEarned: "% of earned",
    litres: "Litres",
    perLitre: "Average per litre",
    total: "Total",
    payback: "Payback",
    paidFor: "Paid for the truck (purchase, clearing, registration)",
    earnedBack: "Earned back since it was bought",
    paidBack: "Share paid back",
    countedFrom: "Counted from",
    expected: "Fully paid back around (straight line from recent months)",
    reached: "Paid for itself in",
    noInvestment: "What the truck cost to buy hasn't been logged.",
    note: "USD. Trips count in the period they loaded; truck costs on the day they were incurred. Km: each route one way, twice when the trip drove back empty.",
  },
  fr: {
    sheet: "Synthèse",
    title: (truck: string) => `Rapport du camion : ${truck}`,
    result: "Résultat",
    earned: "Recettes",
    tripCosts: "Coûts des voyages",
    owningCosts: "Coûts du camion (achat non compté)",
    profit: "Bénéfice",
    profitShare: "Bénéfice, part des recettes",
    collected: "Encaissé",
    overdue: "En retard",
    notInvoiced: "Pas encore facturé",
    perTrip: (n: number) => `Le voyage moyen (${n} ${n <= 1 ? "voyage" : "voyages"})`,
    tripLeft: "Reste après coûts des voyages",
    tripProfit: "Bénéfice, avec sa part des coûts du camion",
    perKm: (km: number) => `Chaque kilomètre (${km.toLocaleString("en-US")} km)`,
    returnKm: "Dont retour à vide (km)",
    kmCosts: "Coûts par km (voyages et camion)",
    kmTripCosts: "Coûts des voyages par km",
    kmProfit: "Bénéfice par km",
    kmLeft: "Reste après coûts des voyages, par km",
    leftOut: "Voyages non comptés : itinéraire sans distance",
    fuel: (n: number) => `Carburant (${n} ${n <= 1 ? "voyage" : "voyages"} avec les litres de tout leur carburant)`,
    kmPerL: "Km par litre",
    lPer100: "Litres aux 100 km",
    fuelPerKm: "Carburant par km",
    fuelLeftOut: "Voyages non comptés : carburant sans litres",
    days: (from: string, to: string) => `Jours (${from} → ${to})`,
    daysTotal: "Jours comptés",
    daysLoaded: "Jours chargés",
    daysShare: "Part des jours chargés",
    avgTrip: "Voyage moyen, en jours (voyages livrés)",
    late: "Voyages en retard",
    profitDay: "Bénéfice par jour",
    byType: "Coûts des voyages par type",
    owningByType: "Coûts du camion par type",
    type: "Type",
    usd: "USD",
    ofEarned: "% des recettes",
    litres: "Litres",
    perLitre: "Prix moyen au litre",
    total: "Total",
    payback: "Retour sur investissement",
    paidFor: "Prix du camion (achat, dédouanement, immatriculation)",
    earnedBack: "Récupéré depuis l'achat",
    paidBack: "Part récupérée",
    countedFrom: "Compté depuis le",
    expected: "Entièrement rentabilisé vers (projection linéaire)",
    reached: "Rentabilisé en",
    noInvestment: "Le coût d'achat du camion n'a pas été saisi.",
    note: "USD. Un voyage compte dans la période de son chargement ; un coût camion à sa date. Km : chaque itinéraire dans un sens, deux fois si le voyage est revenu à vide.",
  },
} as const;

const PCT = "0%";
const day0 = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return { value: new Date(Date.UTC(y, m - 1, d)), type: Date, format: "yyyy-mm-dd" } as Cell;
};

function summarySheet(r: TruckReport, lang: PrintLang, company: string, periodText: string, todayIso: string, hidden: string | null): Row[] {
  const S = SUMMARY[lang];
  const u = unitFigures(r, todayIso);
  const paid = collectionFigures(r);
  const bold = { fontWeight: "bold" as const };
  const head = (text: string): Row => [{ value: text, ...bold, topBorderStyle: "thin" as const }, null, null, null, null];
  const line = (label: string, value: Cell, note?: string): Row => [label, value, note ? { value: note, fontStyle: "italic" as const } : null];
  const rows: Row[] = [
    [{ value: `${company} — ${S.title([r.truck.fleet_no, r.truck.horse_reg].filter(Boolean).join(" · "))}`, fontWeight: "bold", fontSize: 13 }],
    [periodText],
    [{ value: hidden ? `${S.note} ${hidden}` : S.note, fontStyle: "italic" }],
    [],
  ];
  // The result: profit worked out in the sheet from the three lines above it.
  rows.push(head(S.result));
  const first = rows.length + 1; // row number of "Earned"
  rows.push(line(S.earned, num(r.tripRevenue)));
  rows.push(line(S.tripCosts, num(r.tripExpenses)));
  rows.push(line(S.owningCosts, num(r.standingExpenses)));
  rows.push([{ value: S.profit, ...bold }, formula(`B${first}-B${first + 1}-B${first + 2}`, MONEY, false), null]);
  rows.push(line(S.profitShare, formula(`IF(B${first}>0,B${first + 3}/B${first},0)`, PCT)));
  rows.push(line(S.collected, num(paid.collected)));
  rows.push(line(S.overdue, num(paid.overdue)));
  rows.push(line(S.notInvoiced, num(paid.notInvoiced)));
  rows.push([]);

  if (u.perTrip) {
    rows.push(head(S.perTrip(u.perTrip.trips)));
    rows.push(line(S.earned, num(u.perTrip.revenue)));
    rows.push(line(S.tripCosts, num(u.perTrip.tripCosts)));
    rows.push(line(S.tripLeft, num(u.perTrip.left)));
    rows.push(line(S.tripProfit, num(u.perTrip.profit)));
    rows.push([]);
  }
  if (u.perKm) {
    rows.push(head(S.perKm(Math.round(u.perKm.km))));
    if (u.perKm.returnKm > 0) rows.push(line(S.returnKm, int(Math.round(u.perKm.returnKm))));
    rows.push(line(S.earned, num(u.perKm.revenue, RATE)));
    rows.push(line(u.perKm.allCosts === null ? S.kmTripCosts : S.kmCosts, num(u.perKm.allCosts ?? u.perKm.tripCosts, RATE)));
    rows.push(line(u.perKm.profit === null ? S.kmLeft : S.kmProfit, num(u.perKm.profit ?? u.perKm.revenue - u.perKm.tripCosts, RATE)));
    if (u.perKm.leftOut) rows.push(line(S.leftOut, int(u.perKm.leftOut)));
    rows.push([]);
  }
  if (u.fuel) {
    rows.push(head(S.fuel(u.fuel.trips)));
    rows.push(line(S.kmPerL, num(u.fuel.kmPerLitre, "0.00")));
    rows.push(line(S.lPer100, num(u.fuel.litresPer100, "0.0")));
    rows.push(line(S.fuelPerKm, num(u.fuel.costPerKm, RATE)));
    if (u.fuel.leftOut) rows.push(line(S.fuelLeftOut, int(u.fuel.leftOut)));
    rows.push([]);
  }
  if (u.days) {
    rows.push(head(S.days(u.days.from, u.days.to)));
    const d0 = rows.length + 1;
    rows.push(line(S.daysTotal, int(u.days.total)));
    rows.push(line(S.daysLoaded, int(u.days.onTrip)));
    rows.push(line(S.daysShare, formula(`IF(B${d0}>0,B${d0 + 1}/B${d0},0)`, PCT)));
    rows.push(line(S.avgTrip, u.days.avgTripDays === null ? null : num(u.days.avgTripDays, "0.0")));
    rows.push(line(S.late, int(u.days.late)));
    rows.push(line(S.profitDay, num(u.days.profitPerDay)));
    rows.push([]);
  }

  // Where the money went, each with its share of what was earned.
  const share = (rowNo: number) => formula(`IF($B$${first}>0,B${rowNo}/$B$${first},0)`, PCT);
  rows.push(head(S.byType));
  rows.push([S.type, S.usd, S.ofEarned, S.litres, S.perLitre].map((value, i) => ({ value, ...HEAD, ...(i ? { align: "right" as const } : {}) })));
  const t0 = rows.length + 1;
  for (const c of r.tripExpensesByCategory) {
    rows.push([catLabel(lang, c.category), num(c.amountUsd), share(rows.length + 1), c.liters ? num(c.liters, "#,##0") : null, c.avgPricePerLiterUsd ? num(c.avgPricePerLiterUsd, "0.000") : null]);
  }
  const t1 = rows.length;
  rows.push([{ value: S.total, ...TOTAL }, formula(sumOf(1, t0, t1), MONEY, true), formula(`IF($B$${first}>0,B${rows.length + 1}/$B$${first},0)`, PCT, true), null, null]);
  rows.push([]);
  rows.push(head(S.owningByType));
  rows.push([S.type, S.usd, S.ofEarned].map((value, i) => ({ value, ...HEAD, ...(i ? { align: "right" as const } : {}) })));
  const o0 = rows.length + 1;
  for (const c of r.standingExpensesByCategory) rows.push([catLabel(lang, c.category), num(c.amountUsd), share(rows.length + 1)]);
  const o1 = rows.length;
  rows.push([{ value: S.total, ...TOTAL }, formula(sumOf(1, o0, o1), MONEY, true), formula(`IF($B$${first}>0,B${rows.length + 1}/$B$${first},0)`, PCT, true)]);
  rows.push([]);

  // The payback, since the truck was bought (not just this period).
  const b = r.breakeven;
  if (b.status !== "no_data") {
    rows.push(head(S.payback));
    if (b.status === "no_investment") {
      rows.push([S.noInvestment]);
    } else {
      const p0 = rows.length + 1;
      rows.push(line(S.paidFor, num(b.investment)));
      rows.push(line(S.earnedBack, num(b.recovered)));
      rows.push(line(S.paidBack, formula(`IF(B${p0}>0,MAX(0,MIN(1,B${p0 + 1}/B${p0})),0)`, PCT)));
      rows.push(line(S.countedFrom, day0(b.startDate)));
      if (b.status === "reached") rows.push(line(S.reached, txt(b.reachedOn)));
      if (b.status === "projected") rows.push(line(S.expected, txt(b.projectedOn)));
    }
  }
  return rows;
}

// The Trip ledgers sheet of one truck's workbook: each trip's ledger as it
// prints (TripLedgerBody) -- a heading with the trip's details, every cost
// in the order it was paid, then its total, what it earned and what's
// left; and, once money has been allocated to the trip, each allocation
// and what's left from the funds against every cost on the trip. Each
// cost also says where on the route it was paid, as the Cost docket's By
// route view places it. The trip number is on every row, so filtering
// column A leaves one trip's ledger; totals and what's left are formulas.
export type LedgerEvent = Pick<TripEvent, "id" | "event_type" | "location" | "occurred_at" | "from_status" | "to_status"> & { trip_id: string };

const LEDGER = {
  en: {
    sheet: "Trip ledgers",
    title: (truck: string) => `Trip ledgers: ${truck}`,
    note: "Each trip's costs as recorded, in the order they were paid, with their USD value at the rate on file. Part of the route is where the Cost docket's By route view places each cost (the location typed on it, or its date against the border times logged).",
    head: ["Trip", "Date", "Type", "Description", "Place", "Part of the route", "Paid by", "Currency", "Amount", "USD", "Litres", "Receipt"],
    noTrips: "No trips loaded in this period.",
    leftFunds: "Left from the funds (below zero: over the funds)",
    paidBy: { driver_float: "Driver float", office: "Office", agent: "Agent", card: "Card" } as Record<string, string>,
  },
  fr: {
    sheet: "Registres de voyage",
    title: (truck: string) => `Registres de voyage : ${truck}`,
    note: "Les coûts de chaque voyage tels qu'enregistrés, dans l'ordre où ils ont été payés, avec leur valeur en USD au taux enregistré. Partie de l'itinéraire : là où la vue Par itinéraire du registre des coûts place chaque coût (le lieu saisi, ou sa date par rapport aux heures de frontière enregistrées).",
    head: ["Voyage", "Date", "Type", "Libellé", "Lieu", "Partie de l'itinéraire", "Payé par", "Devise", "Montant", "USD", "Litres", "Reçu"],
    noTrips: "Aucun voyage chargé sur cette période.",
    leftFunds: "Reste sur les fonds (sous zéro : dépassement)",
    paidBy: { driver_float: "Fonds du chauffeur", office: "Bureau", agent: "Agent", card: "Carte" } as Record<string, string>,
  },
} as const;

function ledgerSheet(trips: TruckReportTrip[], events: LedgerEvent[], lang: PrintLang, timeZone: string, title: string, period: string): Row[] {
  const L = LEDGER[lang];
  const USD = 9;
  const TITLE_FILL = { backgroundColor: "#F3F5F9", fontWeight: "bold" as const };
  const rows: Row[] = [
    [{ value: title, fontWeight: "bold", fontSize: 13 }],
    [period],
    [{ value: L.note, fontStyle: "italic" }],
    [],
    headRow(L.head, 8),
  ];
  const ordered = [...trips].sort((a, b) => (a.actual_load_date ?? "").localeCompare(b.actual_load_date ?? "") || a.trip_no.localeCompare(b.trip_no));
  if (!ordered.length) rows.push([null, null, null, txt(L.noTrips)]);
  const byTrip = new Map<string, LedgerEvent[]>();
  for (const e of events) byTrip.set(e.trip_id, [...(byTrip.get(e.trip_id) ?? []), e]);
  const delivered = dayIn(timeZone);
  // A total's row: its label beside the USD column's figure.
  const line = (trip: string, text: string, value: Cell, bold = false): Row =>
    [{ value: trip }, null, null, { value: text, ...(bold ? { fontWeight: "bold" as const } : {}) }, null, null, null, null, null, value];

  for (const trip of ordered) {
    const costs = trip.costs ?? [];
    const allocations = trip.allocations ?? [];
    const where = trip.origin && trip.destination ? `${trip.origin} → ${trip.destination}` : trip.route;
    const borders = (trip.borders ?? []).filter(Boolean);
    const details = [
      trip.customer,
      where,
      borders.length ? `${label(lang, "via")} ${borders.join(", ")}` : null,
      trip.trailer_reg ? `${label(lang, "trailer")} ${trip.trailer_reg}` : null,
      trip.driver ? `${label(lang, "driver")} ${trip.driver}` : null,
      trip.actual_load_date ? `${label(lang, "loaded")} ${printDate(lang, trip.actual_load_date)}` : null,
      trip.actual_delivery_at ? `${label(lang, "delivered")} ${printDate(lang, delivered(trip.actual_delivery_at))}` : null,
      status(lang, trip.status),
    ].filter(Boolean).join(" · ");
    rows.push([{ value: trip.trip_no, ...TITLE_FILL }, { value: details, ...TITLE_FILL }, // Shaded but empty, so the details run on across them.
      ...Array.from({ length: 10 }, () => ({ backgroundColor: TITLE_FILL.backgroundColor }))]);

    const part = new Map<string, string>();
    for (const g of costsByLeg(trip, costs, byTrip.get(trip.trip_id) ?? [], timeZone)) {
      for (const x of g.costs) part.set(x.cost.id, legTitle(g.leg, lang));
    }
    const first = rows.length + 1;
    for (const k of costs) {
      rows.push([
        { value: trip.trip_no },
        day(k.incurred_on),
        txt(catLabel(lang, k.category)),
        txt(k.description),
        txt(k.location),
        txt(part.get(k.id)),
        txt(k.paid_by ? (L.paidBy[k.paid_by] ?? k.paid_by) : null),
        txt(k.currency),
        num(Number(k.amount)),
        num(Number(k.amount_usd)),
        k.liters ? num(Number(k.liters), "#,##0.0") : null,
        txt(k.receipt_ref),
      ]);
    }
    if (!costs.length) rows.push([{ value: trip.trip_no }, null, null, { value: label(lang, "no_costs"), fontStyle: "italic" }]);
    const last = first + costs.length - 1;

    const costRow = rows.length + 1;
    rows.push(line(trip.trip_no, label(lang, "total_costs"), formula(sumOf(USD, first, last), MONEY, true), true));
    const revenueRow = rows.length + 1;
    rows.push(line(trip.trip_no, label(lang, "revenue"), num(Number(trip.revenue_usd || 0))));
    // Extra charges the customer agreed to, when there are any.
    const extrasRow = Number(trip.extras_usd || 0) > 0 ? rows.length + 1 : null;
    if (extrasRow) rows.push(line(trip.trip_no, label(lang, "extra_charges_agreed"), num(Number(trip.extras_usd))));
    rows.push(line(trip.trip_no, label(lang, "margin"), formula(`${at(USD, revenueRow)}${extrasRow ? `+${at(USD, extrasRow)}` : ""}-${at(USD, costRow)}`, MONEY, true), true));

    // The funds statement, only once money has been allocated -- as the
    // printed ledger: without any, every cost would read as an overspend.
    if (allocations.length) {
      const firstAlloc = rows.length + 1;
      for (const a of allocations) {
        rows.push([
          { value: trip.trip_no },
          day(a.allocated_on),
          txt(label(lang, "funds_allocated")),
          txt([a.description, a.reference].filter(Boolean).join(" · ")),
          null,
          null,
          null,
          txt(a.currency),
          num(Number(a.amount)),
          num(Number(a.amount_usd)),
        ]);
      }
      const allocRow = rows.length + 1;
      rows.push(line(trip.trip_no, label(lang, "total_allocated"), formula(sumOf(USD, firstAlloc, allocRow - 1), MONEY, true), true));
      const spentRow = rows.length + 1;
      rows.push(line(trip.trip_no, label(lang, "total_spent"), formula(at(USD, costRow))));
      rows.push(line(trip.trip_no, L.leftFunds, formula(`${at(USD, allocRow)}-${at(USD, spentRow)}`, MONEY, true), true));
    }
    rows.push([]);
  }
  return rows;
}
