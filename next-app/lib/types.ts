// Shapes returned by /api/bootstrap, matching the trip_board/billable views
// and reference tables exactly (index.html's S.board / S.billable / etc).

import type { BillingCycle, PeriodTrip } from "@/lib/billing/periodic";

export type OrgRole = "owner" | "admin" | "ops" | "finance" | "viewer";

// Returned by /api/platform/organizations -- platform-admin only, unrelated
// to any single org's own bootstrap payload.
export type Organization = {
  id: string;
  name: string;
  country: string;
  base_currency: string;
  trip_prefix: string;
  invoice_prefix: string;
  // Days running and the late flag count calendar days in this zone.
  time_zone: string;
  created_at: string;
};

// Returned by /api/platform/demo-requests -- platform-admin only, leads
// from the public landing page's demo request form.
export type DemoRequest = {
  id: string;
  created_at: string;
  name: string;
  company: string;
  email: string | null;
  phone: string | null;
  country: string | null;
  fleet_size: string | null;
  message: string | null;
  lang: "en" | "fr";
};

export type TripStatus =
  | "draft"
  | "allocated"
  | "loading"
  | "in_transit"
  | "at_border"
  | "delivered"
  | "pod_received"
  | "invoiced"
  | "closed";

export type BoardTrip = {
  trip_id: string;
  org_id: string;
  trip_no: string;
  status: TripStatus;
  customer: string;
  route: string;
  borders: string[] | null;
  target_days: number | null;
  fleet_no: string | null;
  horse_reg: string | null;
  driver: string | null;
  commodity: string | null;
  tonnage: number | null;
  volume_cbm: number | null;
  container_no: string | null;
  actual_load_date: string | null;
  planned_eta: string | null;
  actual_delivery_at: string | null;
  pod_received_at: string | null;
  days_running: number | null;
  over_target: boolean | null;
  revenue_usd: number;
  cost_usd: number;
  margin_usd: number;
  margin_pct: number | null;
  cost_entries: number;
  docs_pending: number;
  pod_in_hand: boolean;
  last_border: string | null;
  // When the latest border event (arrival or clearance) was logged.
  last_border_at: string | null;
  customer_id: string;
  route_id: string;
  driver_id: string | null;
  truck_id: string | null;
  seal_no: string | null;
  agent_name: string | null;
  // From the New trip form. actual_load_date stays empty until the trip
  // starts loading.
  planned_load_date: string | null;
  // The trailer that went on this trip, recorded when it started loading
  // (null before then, and for trips loaded before trailers were recorded).
  trailer_reg: string | null;
  // The route's two ends, for "From -> To".
  origin: string;
  destination: string;
  // Extra charges the customer agreed to, in USD (part of what the trip
  // earned; margin_usd counts them). revenue_usd is the freight alone.
  extras_usd: number;
  // The customer's own reference for the job (their PO, booking or BL).
  customer_ref: string | null;
  // The trip's latest note (Board → Notes), and when it was written.
  latest_note: string | null;
  latest_note_at: string | null;
};

// One row of a trip's history: a status change (logged by the database
// whenever trips.status changes) or a border arrival/clearance.
export type TripEvent = {
  id: string;
  event_type: string;
  location: string | null;
  occurred_at: string;
  from_status: string | null;
  to_status: string | null;
  recorded_by_email: string | null;
  // Set once someone corrects the time: when it was first logged, and who
  // corrected it (see correct_trip_times).
  corrected_from: string | null;
  corrected_by_email: string | null;
  // A border crossing logged after the fact rather than as it happened.
  added_later: boolean;
};

export type Customer = {
  id: string;
  name: string;
  country: string | null;
  is_active: boolean;
  // How their trips are invoiced (lib/billing/periodic.ts).
  billing: BillingCycle;
  payment_days: number;
  // What prints on their invoices (Admin -> Customers).
  tpin?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  payment_terms?: string | null;
};

export type Route = {
  id: string;
  name: string;
  origin: string | null;
  destination: string | null;
  distance_km: number | null;
  target_days: number | null;
  borders: string[] | null;
  is_active?: boolean;
};

export type RouteBorderPath = {
  id: string;
  route_id: string;
  label: string;
  borders: string[];
};

export type RouteCostTemplateLine = {
  id: string;
  route_id: string;
  category: string;
  amount: number;
  currency: string;
  basis: "per_trip" | "per_tonne" | "per_cbm" | "per_km";
};

export type Truck = {
  id: string;
  fleet_no: string;
  horse_reg: string;
  // The trailer the truck has now; each trip records its own (BoardTrip.trailer_reg).
  trailer_reg: string | null;
  // Only on the truck report (GET /api/reports/trucks/[id]), for its printout.
  make_model?: string | null;
  is_active: boolean;
  purchase_date: string | null;
  truck_type: string;
};

export type Driver = {
  id: string;
  full_name: string;
  is_active: boolean;
};

export type RateCard = {
  id: string;
  customer_id: string;
  route_id: string;
  commodity: string | null;
  rate_amount: number;
  rate_currency: string;
  rate_basis: string;
  valid_from: string;
  valid_to: string | null;
};

export type FxRate = {
  id: string;
  currency: string;
  rate_to_usd: number;
  effective_on: string;
  source: string | null;
};

export type AuditLogEntry = {
  field: string;
  old_value: string | null;
  new_value: string | null;
  edited_by_email: string;
  edited_at: string;
};

export type TripCost = {
  id: string;
  trip_id: string;
  category: string;
  description: string | null;
  amount: number;
  currency: string;
  fx_rate_to_usd: number;
  amount_usd: number;
  incurred_on: string;
  location: string | null;
  paid_by: string | null;
  receipt_ref: string | null;
  receipt_path: string | null;
  liters: number | null;
  price_per_liter: number | null;
  is_empty_return: boolean;
};

// Money allocated to a trip -- the debit side of its balance statement
// (see lib/tripStatement.ts), where every TripCost is a credit.
export type TripAllocation = {
  id: string;
  trip_id: string;
  allocated_on: string;
  amount: number;
  currency: string;
  fx_rate_to_usd: number;
  amount_usd: number;
  description: string | null;
  reference: string | null;
  created_at: string;
};

// Company cashbook (owner/admin/finance only) -- see lib/cashbook/.
export type CashAccountKind = "bank" | "mobile_money" | "cash";

export type CashAccount = {
  id: string;
  name: string;
  kind: CashAccountKind;
  currency: string;
  opening_balance: number;
  opening_date: string;
  is_active: boolean;
};

// Returned by GET /api/cashbook -- the account plus its balance today, the
// day of its latest entry (null if none yet), and its latest balance check
// with how far that check is out as the entries stand now.
export type CashAccountSummary = CashAccount & {
  balance: number;
  last_entry_on: string | null;
  last_check: { checked_on: string; counted: number; difference: number } | null;
};

// A balance check: what the bank app, wallet or cash count said on a day
// (counted), and the cashbook's balance for that day when it was saved
// (book_balance). adjustment_* is the entry that recorded the difference,
// if it recorded one; the difference now is worked out from the entries.
export type CashBalanceCheck = {
  id: string;
  account_id: string;
  checked_on: string;
  counted: number;
  book_balance: number;
  adjustment_id: string | null;
  adjustment_category: string | null;
  note: string | null;
  checked_by_email: string | null;
  created_at: string;
};

// Where a cashbook line came from: typed into the cashbook, or a TMS
// record placed in an account (see the cash_entries view).
export type CashSource = "manual" | "payment" | "trip_cost" | "allocation" | "truck_cost";
export type CashLinkSource = Exclude<CashSource, "manual">;

// One line of an account's statement (a row of the cash_entries view).
// amount is in the account's currency; record_amount/record_currency keep
// a TMS record's own figure when it was in another currency. detail is the
// invoice number for a payment and the cost category for a trip or truck
// cost; counterparty is the customer for a payment and the truck for a
// truck cost.
export type CashEntry = {
  id: string;
  account_id: string;
  occurred_on: string;
  direction: "in" | "out";
  amount: number;
  category: string;
  counterparty: string | null;
  description: string | null;
  reference: string | null;
  transfer_id: string | null;
  source: CashSource;
  detail: string | null;
  paid_by: string | null;
  trip_id: string | null;
  trip_no: string | null;
  record_amount: number | null;
  record_currency: string | null;
  // USD at the rate locked on the entry; null for a payment in another
  // currency (converted at the rate on file the day it arrived instead)
  amount_usd: number | null;
  created_at: string;
};

// A TMS record the cashbook can take that isn't in an account yet (a row
// of the cash_link_sources view): the Cashbook's "To place" list.
export type CashToPlace = {
  source: CashLinkSource;
  id: string;
  occurred_on: string;
  direction: "in" | "out";
  record_amount: number;
  record_currency: string;
  category: string;
  counterparty: string | null;
  description: string | null;
  reference: string | null;
  detail: string | null;
  paid_by: string | null;
  trip_id: string | null;
  trip_no: string | null;
};

export type DocStatus = "pending" | "issued" | "lodged" | "cleared" | "received" | "rejected";

export type TripDocument = {
  id: string;
  trip_id: string;
  doc_type: string;
  doc_number: string | null;
  status: DocStatus;
  storage_path: string | null;
  issued_on: string | null;
  received_on: string | null;
};

// A row of a payment schedule as configured (Admin), before being resolved
// against any particular trip -- see MilestoneDue for that.
// A saved payment-schedule step, as /api/bootstrap lists them: the company
// default when customer_id is null, else that customer's own.
export type ScheduleRow = {
  seq: number;
  customer_id: string | null;
  label: string;
  pct: number;
  amount: number | null;
  requires_pod: boolean;
};

export type PaymentMilestone = {
  label: string;
  amount: number | null;
  pct: number;
  requires_pod: boolean;
};

export type MilestoneDue = {
  seq: number;
  label: string;
  pct: number;
  amount_usd: number;
  requires_pod: boolean;
  raisable: boolean;
  blocked_reason?: "not_started" | "awaiting_pod";
};

export type BillableTrip = {
  trip_id: string;
  trip_no: string;
  customer: string;
  customer_id: string;
  route: string;
  status: TripStatus;
  revenue_usd: number;
  pod_in_hand: boolean;
  milestones_due: MilestoneDue[];
};

export type ArInvoice = {
  id: string;
  invoice_no: string;
  invoice_type: string;
  status: string;
  customer: string;
  currency: string;
  total_due: number;
  paid: number;
  outstanding: number;
  issued_on: string;
  due_on: string;
  days_overdue: number;
  bucket: string;
  trips: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  // A period invoice's first and last days (a month, or half of one); null otherwise.
  period_start: string | null;
  period_end: string | null;
  trip_count: number;
};

export type TruckCost = {
  id: string;
  truck_id: string;
  category: string;
  description: string | null;
  amount: number;
  currency: string;
  fx_rate_to_usd: number;
  amount_usd: number;
  incurred_on: string;
  // A driver salary's driver and the month it pays for ("YYYY-MM-01").
  driver_id?: string | null;
  salary_month?: string | null;
};

// The full BoardTrip shape, not just the revenue/cost figures the summary
// report needs -- the same row also backs a trip's printed ledger when
// the report is asked to include one (see TripLedgerBody). costs is only
// populated then; it's absent otherwise, not an empty array, so the
// print sheet can tell "ledgers weren't requested" apart from "requested
// but this trip has none."
// `facts` is what the report needs beyond the board row (see TripFacts).
export type TruckReportTrip = BoardTrip & { costs?: TripCost[]; allocations?: TripAllocation[]; facts: TripFacts };

// A trip's route distance (one way; null when the route has none set) and
// what its fuel and empty return cost, for the truck report's per-km
// figures and its checks.
export type TripFacts = {
  route_km: number | null;
  fuel_usd: number;
  fuel_liters: number;
  // Fuel logged as a plain amount, with no litres.
  fuel_no_liters_usd: number;
  empty_return_usd: number;
  // What its invoices came to, what's been paid against them and what's
  // overdue, in USD (see lib/reports/collections.ts).
  invoiced_usd: number;
  collected_usd: number;
  overdue_usd: number;
};

export type CategoryAmount = {
  category: string;
  amountUsd: number;
  // Only populated for the "fuel" row. The average covers only entries
  // that recorded liters; withoutLitersUsd is the fuel spend it leaves out.
  liters?: number;
  avgPricePerLiterUsd?: number;
  withoutLitersUsd?: number;
};

export type BreakevenMonth = {
  month: string; // "YYYY-MM"
  revenue: number;
  tripCosts: number;
  operatingCosts: number;
  net: number;
  cumulative: number;
};

// A truck's payback: its whole-life cashflow against what it cost to buy.
// `recovered` is what it has earned back so far (revenue less trip and
// owning costs since purchase; negative if it has cost more than it earned).
// Discriminated on `status`:
//   "no_data"       no purchase date and no recorded activity
//   "no_investment" no purchase cost logged, so there's nothing to pay back
//   "reached"       it has earned back what it cost
//   "too_early"     not one full month of history yet to project from
//   "not_on_track"  the recent monthly average is zero or negative
//   "projected"     a straight-line date from the recent monthly average
type BreakevenBase = { investment: number; startDate: string; months: BreakevenMonth[]; recovered: number };
export type Breakeven =
  | { investment: number; startDate: null; months: []; recovered: number; status: "no_data" }
  | (BreakevenBase & { status: "no_investment" })
  | (BreakevenBase & { status: "reached"; reachedOn: string })
  | (BreakevenBase & { status: "too_early" })
  | (BreakevenBase & { status: "not_on_track"; avgMonthlyNet: number; basisMonths: number })
  | (BreakevenBase & { status: "projected"; projectedOn: string; avgMonthlyNet: number; basisMonths: number; monthsToGo: number });

// A truck's money over a period. Owning costs are its truck costs other
// than buying it (insurance, tyres, repairs...).
export type TruckTotals = { trips: number; revenue: number; tripCosts: number; owningCosts: number; profit: number };

export type TruckReportMonth = {
  key: string; // "YYYY-MM"
  label: string;
  soFar: boolean;
  trips: number;
  revenue: number;
  tripCosts: number;
  owningCosts: number;
};

export type TruckReport = {
  truck: Truck;
  from: string | null;
  to: string | null;
  trips: TruckReportTrip[];
  // Every truck cost in the period, purchase costs included.
  standingCosts: TruckCost[];
  tripRevenue: number;
  tripExpenses: number;
  emptyReturnExpenses: number;
  // Owning costs: truck costs in the period other than buying it.
  standingExpenses: number;
  // Purchase, clearing and registration in the period. Not part of
  // totalExpenses or margin: they're the investment the payback tracks.
  capitalExpenses: number;
  totalExpenses: number;
  margin: number;
  tripExpensesByCategory: CategoryAmount[];
  standingExpensesByCategory: CategoryAmount[];
  // The same truck over the comparison period, when one was asked for.
  previous: (TruckTotals & { from: string; to: string }) | null;
  // The fleet over the same period: how many trucks count (active, or with
  // trips or costs in it), what they averaged, and where this one ranks by
  // profit. Null with fewer than two trucks.
  fleet: { trucks: number; rank: number | null; avg: Omit<TruckTotals, "trips"> } | null;
  // Currencies of invoices left out of the collected figures: no rate on file.
  paymentRatesMissing: string[];
  // Driver salaries left out: the viewer's role doesn't see them.
  salariesHidden?: boolean;
  // The last 12 months (from the truck's first month), oldest first.
  monthly: TruckReportMonth[];
  // Every trip the truck has loaded, in or out of the period: the day it
  // loaded and how many days it ran (null when unknown).
  spans: TripSpan[];
  breakeven: Breakeven;
};

export type TripSpan = { load: string; days: number | null; running: boolean };

// Every truck, route and customer side by side over one period
// (GET /api/reports/compare). Money is in USD; trips count in the period
// they loaded, as everywhere else.
export type CompareMoney = { trips: number; revenue: number; tripCosts: number; invoiced: number; collected: number; overdue: number };

export type CompareTruck = CompareMoney & {
  truck: Pick<Truck, "id" | "fleet_no" | "horse_reg" | "trailer_reg" | "is_active">;
  owningCosts: number;
  // Revenue less trip costs less owning costs.
  profit: number;
  // Km driven (each route one way, twice with an empty return), and
  // whether every trip's route has a distance set.
  km: number;
  kmKnown: boolean;
  // Days with a load on, out of the period's days since the truck's first
  // day; null when it has no first day yet.
  daysOnTrip: number | null;
  days: number | null;
  // Trips that make the figures incomplete: no costs logged, no revenue
  // entered, still on the road. The printed fleet report says so.
  noCosts: number;
  noRevenue: number;
  running: number;
};

export type CompareRoute = CompareMoney & {
  id: string;
  name: string;
  // The route's two ends, for "From" and "To".
  origin: string | null;
  destination: string | null;
  km: number | null;
  targetDays: number | null;
  trucks: number;
  // Loading to delivery, over the delivered trips.
  avgDays: number | null;
  delivered: number;
  late: number;
};

export type CompareCustomer = CompareMoney & { id: string; name: string; late: number };

export type CompareReport = {
  from: string | null;
  to: string | null;
  today: string;
  trucks: CompareTruck[];
  routes: CompareRoute[];
  customers: CompareCustomer[];
  // Trips with no truck assigned: in routes and customers, not in trucks.
  tripsWithoutTruck: number;
  paymentRatesMissing: string[];
  // Driver salaries left out: the viewer's role doesn't see them.
  salariesHidden?: boolean;
};

export type BootstrapPayload = {
  fetchErrors: string[];
  role: OrgRole;
  userId: string;
  board: BoardTrip[];
  // Trips invoiced trip by trip, with what can be raised for each; a
  // customer billed by period only for their advances.
  billable: BillableTrip[];
  // Delivered trips of customers billed by period (monthly or bi-weekly)
  // with money still to invoice.
  periodic: PeriodTrip[];
  paymentMilestones: ScheduleRow[];
  // Extra charges not invoiced yet (waiting for the customer's OK, or agreed).
  charges: TripCharge[];
  // Papers not in yet (trip_documents still pending), by trip.
  pendingDocs: { trip_id: string; doc_type: string }[];
  ar: ArInvoice[];
  fx: FxRate[];
  customers: Customer[];
  routes: Route[];
  trucks: Truck[];
  drivers: Driver[];
  rateCards: RateCard[];
  routeBorderPaths: RouteBorderPath[];
  routeCostTemplates: RouteCostTemplateLine[];
  // The company's public quote page, for those who see its requests
  // (CAN_SEE_QUOTE_REQUESTS); null when it has none or the role doesn't.
  quotes?: { slug: string; live: boolean; newRequests: number } | null;
};

// One line of an invoice's history (GET /api/invoices/[id], Billing's invoice
// pop-up), oldest first. `at` is a moment, or a calendar day when `day` (the
// due date); `by` is who did it, where that was recorded.
export type InvoiceHistoryEvent = {
  at: string;
  day: boolean;
  kind: "raised" | "payment" | "paid" | "due" | "removed" | "cancelled";
  text: string;
  by: string | null;
  note: string | null;
};

// An extra charge on a trip, passed back to the customer (Cost docket ->
// Extra charges): costs and detention not in the agreed freight. It waits
// for the customer's OK (agreed_at), then is invoiced (invoice_id).
export type ChargeKind = "detention" | "demurrage" | "storage" | "border_fees" | "escort" | "rerouting" | "other";

export type TripCharge = {
  id: string;
  trip_id: string;
  kind: ChargeKind;
  description: string | null;
  quantity: number;
  unit_price: number;
  amount: number;
  currency: string;
  incurred_on: string | null;
  place: string | null;
  cost_id: string | null;
  agreed_at: string | null;
  agreed_ref: string | null;
  invoice_id: string | null;
  created_at: string;
  // Only from GET /api/trips/[id]/detail: the invoice's number, and who
  // recorded the customer's OK.
  invoice_no?: string | null;
  agreed_by_email?: string | null;
};
