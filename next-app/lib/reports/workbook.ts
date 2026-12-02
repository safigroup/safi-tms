import "server-only";
import writeXlsxFile, { type Cell, type Row } from "write-excel-file/node";
import { dayIn } from "@/lib/format";
import { catLabel, printSpan, statusLabel, type PrintLang } from "@/lib/print/translations";
import { CAPITAL_CATEGORIES, NON_CASH_CATEGORIES } from "@/lib/trucks/costs";
import { tripDays } from "./detail";
import type { CompareCost, CompareTrip } from "./compare";
import type { CompareReport } from "@/lib/types";

// The Reports page's period as an Excel workbook: every truck, route and
// customer side by side (lib/reports/compare.ts, the figures on screen),
// then every trip and every truck cost behind them. From one truck's
// report, the same sheets for that truck alone. English or French.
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
    noTruck: (n: number) => `${n} ${n === 1 ? "trip has" : "trips have"} no truck: in Routes, Customers and Trips, not in Trucks.`,
    sheets: { trucks: "Trucks", routes: "Routes", customers: "Customers", trips: "Trips", costs: "Truck costs" },
    total: "Total",
    yes: "Yes",
    no: "No",
    blankKm: "A blank km: a route has no distance set (Admin → Routes).",
    trucks: ["Truck", "Plate", "Current trailer", "In service", "Trips", "Km", "Earned", "Trip costs", "Owning costs", "Profit", "Profit per km", "Days with a load", "Days in period", "Invoiced", "Collected", "Overdue", "Trips with no costs", "Trips with no revenue", "Trips on the road"],
    routes: ["Route", "From", "To", "Km one way", "Trips", "Trucks", "Earned", "Trip costs", "Left over", "Left over per trip", "Days a trip", "Target days", "Late trips", "Invoiced", "Collected", "Overdue"],
    customers: ["Customer", "Trips", "Earned", "Trip costs", "Left over", "Invoiced", "Not invoiced", "Collected", "Unpaid", "Overdue", "Late trips"],
    trips: ["Trip", "Loaded", "Delivered", "Status", "Truck", "Plate", "Trailer", "Driver", "Customer", "Route", "From", "To", "Km", "Days", "Late", "Earned", "Trip costs", "Left over", "Invoiced", "Collected", "Overdue"],
    costs: ["Date", "Truck", "Plate", "Type", "Description", "Currency", "Amount", "USD", "Buying the truck", "Book entry, no cash"],
  },
  fr: {
    reports: "Rapports",
    period: "Période",
    allTime: "Depuis le début",
    usd: "Montants en USD. Un voyage compte dans la période de son chargement ; un coût camion à sa date. Le bénéfice ne compte pas l'achat des camions (achat, dédouanement, immatriculation).",
    missing: "Facturé et encaissé ne comptent pas les factures dans ces devises (aucun taux de change enregistré) :",
    noTruck: (n: number) => `${n} ${n <= 1 ? "voyage n'a" : "voyages n'ont"} pas de camion : dans Itinéraires, Clients et Voyages, pas dans Camions.`,
    sheets: { trucks: "Camions", routes: "Itinéraires", customers: "Clients", trips: "Voyages", costs: "Coûts camions" },
    total: "Total",
    yes: "Oui",
    no: "Non",
    blankKm: "Km vide : un itinéraire sans distance (Admin → Routes).",
    trucks: ["Camion", "Immatriculation", "Remorque actuelle", "En service", "Voyages", "Km", "Recettes", "Coûts des voyages", "Coûts du camion", "Bénéfice", "Bénéfice par km", "Jours chargés", "Jours de la période", "Facturé", "Encaissé", "En retard", "Voyages sans coûts", "Voyages sans recette", "Voyages en route"],
    routes: ["Itinéraire", "Départ", "Arrivée", "Km (aller)", "Voyages", "Camions", "Recettes", "Coûts des voyages", "Reste", "Reste par voyage", "Jours par voyage", "Objectif (jours)", "Voyages en retard", "Facturé", "Encaissé", "En retard"],
    customers: ["Client", "Voyages", "Recettes", "Coûts des voyages", "Reste", "Facturé", "Non facturé", "Encaissé", "Impayé", "En retard", "Voyages en retard"],
    trips: ["Voyage", "Chargé le", "Livré le", "Statut", "Camion", "Immatriculation", "Remorque", "Chauffeur", "Client", "Itinéraire", "Départ", "Arrivée", "Km", "Jours", "En retard", "Recettes", "Coûts des voyages", "Reste", "Facturé", "Encaissé", "En retard (montant)"],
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
}): Promise<Buffer> {
  const { report: c, trips, costs, lang, company, timeZone, truck } = input;
  const w = WORDS[lang];
  const yn = (b: boolean) => (b ? w.yes : w.no);
  const periodText = c.from && c.to
    ? `${printSpan(lang, c.from, c.to)} (${c.from} → ${c.to})`
    : c.from ? `${c.from} →` : c.to ? `→ ${c.to}` : `${w.allTime} (→ ${c.today})`;

  // The top of a report sheet; its table's header is on row 5, data from 6.
  const top = (sheet: string, notes: string[] = []): Row[] => [
    [{ value: `${company} — ${w.reports}: ${sheet}${truck ? ` (${truck})` : ""}`, fontWeight: "bold", fontSize: 13 }],
    [`${w.period}: ${periodText}`],
    [{ value: [w.usd, ...notes].join(" "), fontStyle: "italic" }],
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
        txt(statusLabel(lang, t.status)),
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
        num(Number(t.revenue_usd || 0)),
        num(Number(t.cost_usd || 0)),
        formula(`${at(15, n)}-${at(16, n)}`),
        num(t.invoiced),
        num(t.collected),
        num(t.overdue),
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
  return writeXlsxFile([
    { sheet: w.sheets.trucks, data: truckRows, columns: widths([12, 13, 16, 10, 8, 10, 13, 13, 13, 13, 11, 11, 11, 13, 13, 13, 11, 11, 11]), stickyRowsCount: 5, stickyColumnsCount: 1 },
    { sheet: w.sheets.routes, data: routeRows, columns: widths([30, 22, 22, 10, 8, 8, 13, 13, 13, 13, 10, 10, 10, 13, 13, 13]), stickyRowsCount: 5, stickyColumnsCount: 1 },
    { sheet: w.sheets.customers, data: customerRows, columns: widths([34, 8, 13, 13, 13, 13, 13, 13, 13, 13, 10]), stickyRowsCount: 5, stickyColumnsCount: 1 },
    { sheet: w.sheets.trips, data: tripRows, columns: widths([16, 11, 11, 16, 9, 11, 12, 20, 30, 28, 20, 20, 9, 7, 8, 12, 12, 12, 12, 12, 12]), stickyRowsCount: 1, stickyColumnsCount: 1 },
    { sheet: w.sheets.costs, data: costRows, columns: widths([11, 9, 11, 16, 40, 9, 15, 13, 10, 14]), stickyRowsCount: 1 },
  ]).toBuffer();
}
