import { lab as englishLabel } from "@/lib/format";

// Shared by every print sheet (invoice, trip ledger, truck report,
// estimate) -- translates only the fixed scaffolding those sheets
// control (titles, column headers, section labels, the closed set of
// category/status codes). Never translates free text an admin typed in
// -- a cost description, a customer's address, a payment-milestone
// label -- since auto-translating arbitrary text risks mistranslating a
// financial document; that stays exactly as entered, in whatever
// language it was written.
export type PrintLang = "en" | "fr";

const STRINGS: Record<string, { en: string; fr: string }> = {
  // document titles
  trip_ledger: { en: "Trip Ledger", fr: "Registre de voyage" },
  truck_report: { en: "Truck Report", fr: "Rapport du camion" },
  invoice: { en: "Invoice", fr: "Facture" },
  cost_estimate: { en: "Cost Estimate", fr: "Devis estimatif" },
  printed: { en: "Printed", fr: "Imprimé le" },
  issued: { en: "Issued", fr: "Émise le" },
  due: { en: "Due", fr: "Échéance" },

  // shared section labels
  trip: { en: "Trip", fr: "Voyage" },
  route: { en: "Route", fr: "Itinéraire" },
  customer: { en: "Customer", fr: "Client" },
  truck: { en: "Truck", fr: "Camion" },
  trailer: { en: "Trailer", fr: "Remorque" },
  driver: { en: "Driver", fr: "Chauffeur" },
  container: { en: "Container", fr: "Conteneur" },
  your_ref: { en: "Your ref.", fr: "Votre réf." },
  agent: { en: "Agent", fr: "Agent" },
  status: { en: "Status", fr: "Statut" },
  stage: { en: "Stage", fr: "Étape" },
  loaded: { en: "Loaded", fr: "Chargé le" },
  delivered: { en: "Delivered", fr: "Livré le" },
  via: { en: "Via", fr: "Via" },
  days: { en: "Days", fr: "Jours" },

  // table headers
  date: { en: "Date", fr: "Date" },
  category: { en: "Category", fr: "Catégorie" },
  cost_category: { en: "Cost category", fr: "Catégorie de coût" },
  description: { en: "Description", fr: "Description" },
  currency: { en: "Currency", fr: "Devise" },
  amount: { en: "Amount", fr: "Montant" },
  qty: { en: "Qty", fr: "Qté" },
  rate: { en: "Rate", fr: "Taux" },
  basis: { en: "Basis", fr: "Base" },

  // totals / money labels
  revenue: { en: "Revenue", fr: "Recette" },
  cost: { en: "Cost", fr: "Coût" },
  total_costs: { en: "Total costs", fr: "Coûts totaux" },
  margin: { en: "Margin", fr: "Marge" },
  subtotal: { en: "Subtotal", fr: "Sous-total" },
  received_to_date: { en: "Received to date", fr: "Reçu à ce jour" },
  amount_due: { en: "Amount due", fr: "Montant dû" },
  estimated_total_cost: { en: "Estimated total cost", fr: "Coût total estimé" },
  estimated_revenue: { en: "Estimated revenue", fr: "Recette estimée" },
  estimated_margin: { en: "Estimated margin", fr: "Marge estimée" },

  // invoice-specific
  invoice_to: { en: "Invoice to", fr: "Facturé à" },
  payment_terms: { en: "Payment terms", fr: "Conditions de paiement" },
  remit_to: { en: "Remit to", fr: "Payable à" },

  // trip ledger
  no_costs: { en: "No costs recorded on this trip.", fr: "Aucun coût enregistré pour ce voyage." },
  empty_return_tag: { en: "Empty return", fr: "Retour à vide" },
  empty_return_total: { en: "Of which, empty return legs", fr: "Dont retours à vide" },

  // the ledger by day or by route (Cost docket -> Show)
  along_route: { en: "Along the route", fr: "Le long de l'itinéraire" },
  by_category: { en: "By category", fr: "Par catégorie" },
  per_liter: { en: "per litre", fr: "le litre" },
  stretch: { en: "Stretch", fr: "Tronçon" },
  when: { en: "When", fr: "Dates" },
  costs_count: { en: "Costs", fr: "Coûts" },
  share: { en: "Share", fr: "Part" },
  at_place: { en: "At", fr: "À" },
  back_empty: { en: "Driving back empty", fr: "Retour à vide" },
  not_placed: { en: "Not placed on the route", fr: "Non placé sur l'itinéraire" },
  no_border_times: { en: "No border times logged", fr: "Heures de frontière non saisies" },
  at_the_border: { en: "at the border", fr: "à la frontière" },
  route_basis: {
    en: "Each cost is placed by the place named on it (a border on the route, the loading point or the destination), otherwise by its date against the border times logged for the trip.",
    fr: "Chaque coût est placé selon le lieu indiqué (une frontière de l'itinéraire, le lieu de chargement ou la destination), sinon selon sa date par rapport aux heures de frontière saisies pour le voyage.",
  },

  // trip funds statement: money allocated to the trip against every trip cost
  balance_statement: { en: "Trip funds statement", fr: "Relevé des fonds du voyage" },
  funds_note: {
    en: "Money allocated to the trip, and every cost on the trip whoever paid it, with the running balance.",
    fr: "Fonds alloués au voyage et tous les coûts du voyage, quel que soit le payeur, avec le solde courant.",
  },
  entry: { en: "Entry", fr: "Libellé" },
  debit: { en: "Debit", fr: "Débit" },
  credit: { en: "Credit", fr: "Crédit" },
  balance: { en: "Balance", fr: "Solde" },
  funds_allocated: { en: "Funds allocated", fr: "Fonds alloués" },
  total_allocated: { en: "Total allocated", fr: "Total alloué" },
  total_spent: { en: "Trip costs", fr: "Coûts du voyage" },
  budget_remaining: { en: "Left from the funds", fr: "Reste sur les fonds" },
  overspent: { en: "Over the funds by", fr: "Dépassement des fonds" },

  // cashbook account statement
  account_statement: { en: "Account statement", fr: "Relevé de compte" },
  account: { en: "Account", fr: "Compte" },
  period: { en: "Period", fr: "Période" },

  // a customer's statement (Billing -> Customers)
  statement: { en: "Statement", fr: "Relevé" },
  account_of: { en: "Account of", fr: "Compte de" },
  balance_due: { en: "Balance due", fr: "Solde dû" },
  details: { en: "Details", fr: "Détails" },
  invoiced_col: { en: "Invoiced", fr: "Facturé" },
  paid_col: { en: "Paid", fr: "Payé" },
  payment_word: { en: "Payment", fr: "Paiement" },
  not_yet_due: { en: "Not yet due", fr: "Pas encore échu" },
  late_1_30: { en: "1–30 days late", fr: "1–30 jours de retard" },
  late_31_60: { en: "31–60 days late", fr: "31–60 jours de retard" },
  late_60: { en: "Over 60 days late", fr: "Plus de 60 jours de retard" },
  total_due: { en: "Total due", fr: "Total dû" },
  unpaid_invoices: { en: "Unpaid invoices", fr: "Factures impayées" },
  days_to_pay: { en: "days to pay", fr: "jours pour payer" },
  on_receipt: { en: "payable on receipt", fr: "payable à réception" },
  nothing_unpaid: { en: "Nothing unpaid.", fr: "Aucune facture impayée." },
  // an extra charge on an invoice (detention, demurrage...)
  extra_charge: { en: "Extra charge", fr: "Frais supplémentaire" },
  extra_charges_agreed: { en: "Extra charges", fr: "Frais supplémentaires" },
  // an invoice not raised yet (the Raise pop-up's preview)
  number_on_raising: { en: "Number given on raising", fr: "Numéro attribué à l'émission" },

  // an invoice's trip: what went, and who drove it
  shipment: { en: "Shipment", fr: "Transport" },
  cargo: { en: "Cargo", fr: "Marchandise" },
  truck_driver: { en: "Truck & driver", fr: "Camion et chauffeur" },

  // monthly invoice: a line per trip
  dates: { en: "Dates", fr: "Dates" },
  freight: { en: "Freight", fr: "Fret" },
  invoiced_before: { en: "Invoiced before", fr: "Déjà facturé" },
  monthly_terms: {
    en: "Invoiced monthly for the trips delivered in the period.",
    fr: "Facturation mensuelle des voyages livrés au cours de la période.",
  },
  biweekly_terms: {
    en: "Invoiced twice a month for the trips delivered in the period.",
    fr: "Facturation bimensuelle des voyages livrés au cours de la période.",
  },
  // an invoice's terms when its customer has none of its own: "... 14 Jan 2027."
  payment_due_by: { en: "Payment due by", fr: "Paiement à régler au plus tard le" },
  // a per-trip invoice's trip account: every stage of the trip, and what's left
  trip_account: { en: "Trip account", fr: "Compte du voyage" },
  as_at: { en: "As at", fr: "Au" },
  agreed_freight: { en: "Agreed freight", fr: "Fret convenu" },
  this_invoice: { en: "this invoice", fr: "cette facture" },
  issued_col: { en: "Issued", fr: "Émise" },
  received_col: { en: "Received", fr: "Reçu" },
  received_on: { en: "on", fr: "le" },
  not_yet_invoiced: { en: "Not yet invoiced", fr: "Pas encore facturé" },
  trip_total: { en: "Total for the trip", fr: "Total du voyage" },
  balance_to_pay: { en: "Balance to pay", fr: "Solde à payer" },
  credit_on_trip: { en: "Overpaid on the trip", fr: "Trop-perçu sur le voyage" },
  balance_brought_forward: { en: "Balance brought forward", fr: "Solde reporté" },
  money_in_dr: { en: "Money in (Dr)", fr: "Entrées (débit)" },
  money_out_cr: { en: "Money out (Cr)", fr: "Sorties (crédit)" },
  total_in: { en: "Total money in", fr: "Total des entrées" },
  total_out: { en: "Total money out", fr: "Total des sorties" },
  closing_balance: { en: "Closing balance", fr: "Solde de clôture" },
  kind_bank: { en: "Bank", fr: "Banque" },
  kind_mobile_money: { en: "Mobile money", fr: "Mobile money" },
  kind_cash: { en: "Cash", fr: "Caisse" },
  // what a cashbook line came from, when TMS put it there
  src_payment: { en: "Customer payment", fr: "Paiement client" },
  src_trip_cost: { en: "Trip cost", fr: "Coût de voyage" },
  src_allocation: { en: "Trip allocation", fr: "Fonds alloués" },
  src_truck_cost: { en: "Truck cost", fr: "Coût camion" },
  paid_office: { en: "paid by office", fr: "payé par le bureau" },
  paid_agent: { en: "paid by agent", fr: "payé par l'agent" },
  paid_card: { en: "paid by card", fr: "payé par carte" },
  // cashbook monthly summary groups
  sum_payments: { en: "Customer payments", fr: "Paiements clients" },
  sum_allocations: { en: "Trip allocations", fr: "Fonds alloués aux voyages" },
  sum_trip_costs: { en: "Trip costs", fr: "Coûts de voyage" },
  sum_truck_costs: { en: "Truck costs", fr: "Coûts camion" },

  // basis suffixes (estimate table)
  flat: { en: "flat", fr: "forfait" },
  per_tonne_suffix: { en: "/ tonne", fr: "/ tonne" },
  per_cbm_suffix: { en: "/ m³", fr: "/ m³" },
  per_km_suffix: { en: "/ km", fr: "/ km" },
  estimate_disclaimer: {
    en: "Worked out from what our trips on this route and similar ones have cost, with fuel and currencies at today's prices. Actual costs may vary.",
    fr: "Établie à partir du coût de nos voyages sur cet itinéraire et des itinéraires semblables, avec le carburant et les devises aux prix du jour. Les coûts réels peuvent varier.",
  },
  // a route estimate's lines
  at_border: { en: "At", fr: "À" },
  other_places: { en: "other places", fr: "autres lieux" },
  typical_range: { en: "Trips like this have cost", fr: "Les voyages semblables ont coûté" },
  owning_costs_days: { en: "Truck owning costs, days a trip:", fr: "Coûts de possession du camion, jours par voyage :" },
  estimated_full_cost: { en: "Estimated full cost", fr: "Coût complet estimé" },
  trip_costs: { en: "Trip costs", fr: "Coûts du voyage" },
};

export function t(lang: PrintLang, key: keyof typeof STRINGS): string {
  return STRINGS[key][lang];
}

// Dates as people write them: "7 Nov 2026", "7 nov. 2026" (and "1er" for
// the first of the month in French). Calendar dates (YYYY-MM-DD) only --
// turn a moment into the company's date with dayIn() first.
const MONTHS: Record<PrintLang, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  fr: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
};
const ymd = (iso: string) => iso.slice(0, 10).split("-").map(Number) as [number, number, number];
const dayNo = (lang: PrintLang, d: number) => (lang === "fr" && d === 1 ? "1er" : String(d));

export function printDate(lang: PrintLang, iso: string, year = true): string {
  const [y, m, d] = ymd(iso);
  return `${dayNo(lang, d)} ${MONTHS[lang][m - 1]}${year ? " " + y : ""}`;
}

// A month, from "YYYY-MM" or a date: "Oct 2029", "oct. 2029".
export function printMonth(lang: PrintLang, key: string): string {
  const [y, m] = ymd(key.length === 7 ? key + "-01" : key);
  return `${MONTHS[lang][m - 1]} ${y}`;
}

// "1–28 Nov 2026", "1 Oct – 28 Nov 2026", "1 Oct 2025 – 28 Nov 2026".
// With year off, a range inside one year drops it.
export function printSpan(lang: PrintLang, from: string, to: string, year = true): string {
  const [fy, fm, fd] = ymd(from);
  const [ty, tm, td] = ymd(to);
  if (fy !== ty) return `${printDate(lang, from)} – ${printDate(lang, to)}`;
  const tail = printDate(lang, to, year);
  if (fm !== tm) return `${printDate(lang, from, false)} – ${tail}`;
  return fd === td ? tail : `${dayNo(lang, fd)}–${tail}`;
}

// Fixed vocabulary (trip_costs/truck_costs categories, trip status) --
// unlike free text, these are a closed set of codes the app itself
// defines, so a translation table is safe. Anything not in the table
// (there shouldn't be, but codes can only grow) falls back to the same
// underscore-stripped label English gets.
const CATEGORY_FR: Record<string, string> = {
  fuel: "Carburant",
  driver_advance: "Avance chauffeur",
  driver_allowance: "Indemnité chauffeur",
  border_fees: "Frais de douane",
  customs_duty: "Droits de douane",
  clearing_agent: "Agent en douane",
  tolls: "Péages",
  weighbridge: "Pont-bascule",
  permits: "Permis",
  escort: "Escorte",
  demurrage: "Surestarie",
  detention: "Détention",
  repairs: "Réparations",
  tyres: "Pneus",
  police: "Police",
  parking: "Stationnement",
  offloading: "Déchargement",
  tracking: "Suivi GPS",
  transfer_fees: "Frais de transfert",
  penalties: "Pénalités",
  other: "Autre",
  purchase: "Achat",
  clearing: "Dédouanement",
  registration: "Immatriculation",
  maintenance: "Entretien",
  insurance: "Assurance",
  licensing: "Licences",
  depreciation: "Amortissement",
  driver_salary: "Salaire chauffeur",
};

const STATUS_FR: Record<string, string> = {
  draft: "Brouillon",
  allocated: "Attribué",
  loading: "Chargement",
  in_transit: "En transit",
  at_border: "À la frontière",
  delivered: "Livré",
  pod_received: "Preuve de livraison reçue",
  invoiced: "Facturé",
  closed: "Clôturé",
  cancelled: "Annulé",
};

// The three legacy invoice_type values from before named payment
// milestones existed -- anything else (a milestone's own admin-entered
// label, e.g. "On loading") is free text and stays exactly as entered.
const INVOICE_TYPE_FR: Record<string, string> = {
  loading: "Chargement",
  delivery: "Livraison",
  full: "Intégral",
  monthly: "Mensuelle",
  biweekly: "Bimensuelle",
  extra_charges: "Frais supplémentaires",
};

// Printed as a name, capitalised like the French ones: "Fuel", "Border fees".
export function catLabel(lang: PrintLang, code: string): string {
  const label = (lang === "fr" ? CATEGORY_FR[code] : undefined) ?? englishLabel(code);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function statusLabel(lang: PrintLang, code: string): string {
  if (lang === "en") return englishLabel(code);
  return STATUS_FR[code] ?? englishLabel(code);
}

// Billing stages are named by each company ("On delivery", "At container
// drop-off"); the usual ones are put into French, the rest print as typed.
const STAGE_FR: Record<string, string> = {
  "on loading": "Au chargement",
  "at loading": "Au chargement",
  "on delivery": "À la livraison",
  "at delivery": "À la livraison",
  delivered: "À la livraison",
  "on offloading": "Au déchargement",
  "at offloading": "Au déchargement",
  "at container drop-off": "À la restitution du conteneur",
  "at container dropoff": "À la restitution du conteneur",
  "on container drop-off": "À la restitution du conteneur",
  "on container dropoff": "À la restitution du conteneur",
};

export function invoiceTypeLabel(lang: PrintLang, code: string): string {
  if (code === "extra_charges") return lang === "fr" ? "Frais supplémentaires" : "Extra charges";
  if (lang === "en") return englishLabel(code);
  return INVOICE_TYPE_FR[code] ?? STAGE_FR[code.trim().toLowerCase()] ?? englishLabel(code);
}

// A customer's country, stored as a code ("CD"), printed in full. The
// formal names, as they'd read on an invoice; any other code is named by
// the browser, and anything that isn't a code prints as typed.
const COUNTRY: Record<string, { en: string; fr: string }> = {
  CD: { en: "Democratic Republic of the Congo", fr: "République démocratique du Congo" },
  CG: { en: "Republic of the Congo", fr: "République du Congo" },
  TZ: { en: "Tanzania", fr: "Tanzanie" },
  ZM: { en: "Zambia", fr: "Zambie" },
};

// How a payment came in (Billing's methods), for a statement line:
// "bank transfer", "virement bancaire". Anything else stays as typed.
const PAY_METHOD_FR: Record<string, string> = { "bank transfer": "virement bancaire", cash: "espèces", "mobile money": "mobile money", cheque: "chèque" };
export function payMethodLabel(lang: PrintLang, method: string): string {
  const k = method.trim().toLowerCase();
  return lang === "fr" ? (PAY_METHOD_FR[k] ?? method) : k;
}

export function countryName(lang: PrintLang, code: string | null | undefined): string {
  const c = (code ?? "").trim();
  if (!/^[A-Za-z]{2}$/.test(c)) return c;
  const up = c.toUpperCase();
  if (COUNTRY[up]) return COUNTRY[up][lang];
  try {
    return new Intl.DisplayNames([lang], { type: "region" }).of(up) ?? up;
  } catch {
    return up;
  }
}
