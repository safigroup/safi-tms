import { monthBounds, monthName } from "@/lib/trucks/salaries";

// Billing by period: a customer billed monthly or bi-weekly gets one invoice
// a period with a line per trip (raise_period_invoice), instead of an
// invoice per trip per payment milestone. Shared by the Billing page, the
// Overview, the Board and the sidebar's count, so they all agree on what's
// due.
//
//   per_trip          an invoice per milestone per trip, as before
//   monthly           everything on the month's invoice
//   monthly_advance   advances (milestones that don't need the POD) still
//                     raised trip by trip; the balance on the month's invoice
//   biweekly          everything on the half month's invoice: the 1st-15th,
//                     then the 16th to the month's end
//   biweekly_advance  as monthly_advance, by half month

export type BillingCycle = "per_trip" | "monthly" | "monthly_advance" | "biweekly" | "biweekly_advance";

export const BILLING_CYCLES: BillingCycle[] = ["per_trip", "monthly", "monthly_advance", "biweekly", "biweekly_advance"];

export const BILLING_LABEL: Record<BillingCycle, string> = {
  per_trip: "Per trip",
  monthly: "Monthly, all at month end",
  monthly_advance: "Monthly, advance on loading per trip",
  biweekly: "Bi-weekly (1st–15th, 16th–month end), all at period end",
  biweekly_advance: "Bi-weekly (1st–15th, 16th–month end), advance on loading per trip",
};

export type Cycle = "monthly" | "biweekly";

export const CYCLE_LABEL: Record<Cycle, string> = { monthly: "Monthly", biweekly: "Bi-weekly" };

export function cycleOf(billing: string | null | undefined): Cycle | null {
  if (billing === "monthly" || billing === "monthly_advance") return "monthly";
  if (billing === "biweekly" || billing === "biweekly_advance") return "biweekly";
  return null;
}

export const isPeriodic = (billing: string | null | undefined) => cycleOf(billing) !== null;

// Billed by period, but each trip's advance still invoiced on its own.
export const withAdvance = (billing: string | null | undefined) => billing === "monthly_advance" || billing === "biweekly_advance";

// A billing period, its first and last days.
export type Period = { start: string; end: string };

// The period a day falls in: its month, or for bi-weekly the 1st-15th or the
// 16th to the month's end (the same periods raise_period_invoice takes).
export function periodOf(day: string, cycle: Cycle): Period {
  const month = day.slice(0, 7);
  const end = monthBounds(month)?.end ?? `${month}-28`;
  if (cycle === "monthly") return { start: `${month}-01`, end };
  return Number(day.slice(8, 10)) <= 15 ? { start: `${month}-01`, end: `${month}-15` } : { start: `${month}-16`, end };
}

function dayBefore(day: string) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// "November 2026" for a whole month, "1–15 Nov 2026" for part of one.
export function periodLabel(start: string, end: string, locale = "en-GB") {
  if (start.endsWith("-01") && monthBounds(start.slice(0, 7))?.end === end) return monthName(start, locale);
  const month = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${start}T00:00:00Z`));
  return `${Number(start.slice(8, 10))}–${Number(end.slice(8, 10))} ${month}`;
}

// What the customer's invoices are called, for counts: "monthly invoices".
export function periodicNoun(cycles: Cycle[], n: number) {
  const s = n === 1 ? "" : "s";
  const set = new Set(cycles);
  if (set.size === 1 && set.has("monthly")) return `monthly invoice${s}`;
  if (set.size === 1 && set.has("biweekly")) return `bi-weekly invoice${s}`;
  return `monthly or bi-weekly invoice${s}`;
}

// A delivered trip of a customer billed by period, with money still to
// invoice. delivered_on is the company's calendar day.
export type PeriodTrip = {
  trip_id: string;
  customer_id: string;
  customer: string;
  cycle: Cycle;
  revenue: number;
  // Already on a live invoice (an advance, or an earlier part).
  invoiced: number;
  // What the period's invoice would bill: revenue less invoiced.
  remaining: number;
  pod_in_hand: boolean;
  delivered_on: string;
  pod_on: string | null;
};

// A period's invoice is due once the period is over: the trip's period
// ended before today, and its POD is in hand.
export function isDue(t: PeriodTrip, todayIso: string) {
  return t.pod_in_hand && periodOf(t.delivered_on, t.cycle).end < todayIso;
}

export type PeriodCustomer = {
  customer_id: string;
  customer: string;
  cycle: Cycle;
  trips: PeriodTrip[];
  // The latest finished period with something ready, which Billing opens on.
  duePeriod: Period | null;
  due: PeriodTrip[];
  dueAmount: number;
  waiting: PeriodTrip[];
  waitingAmount: number;
  // Delivered in the current period with the POD in hand: can be invoiced early.
  current: PeriodTrip[];
};

const sum = (ts: PeriodTrip[]) => Math.round(ts.reduce((s, t) => s + t.remaining, 0) * 100) / 100;

export function periodicByCustomer(trips: PeriodTrip[], todayIso: string): PeriodCustomer[] {
  const by = new Map<string, PeriodTrip[]>();
  for (const t of trips) by.set(t.customer_id, [...(by.get(t.customer_id) ?? []), t]);
  return [...by.values()]
    .map((ts) => {
      const sorted = ts.slice().sort((a, b) => a.delivered_on.localeCompare(b.delivered_on));
      const cycle = sorted[0].cycle;
      const due = sorted.filter((t) => isDue(t, todayIso));
      const waiting = sorted.filter((t) => !t.pod_in_hand);
      return {
        customer_id: sorted[0].customer_id,
        customer: sorted[0].customer,
        cycle,
        trips: sorted,
        duePeriod: due.length ? periodOf(due[due.length - 1].delivered_on, cycle) : null,
        due,
        dueAmount: sum(due),
        waiting,
        waitingAmount: sum(waiting),
        current: sorted.filter((t) => t.pod_in_hand && !isDue(t, todayIso)),
      };
    })
    .sort((a, b) => b.dueAmount - a.dueAmount || a.customer.localeCompare(b.customer));
}

// The period Billing offers first for a customer: the latest finished
// period with trips ready, else the last period, else the latest period
// with deliveries.
export function defaultPeriod(c: PeriodCustomer, todayIso: string): Period {
  if (c.duePeriod) return c.duePeriod;
  const last = periodOf(dayBefore(periodOf(todayIso, c.cycle).start), c.cycle);
  if (c.trips.some((t) => t.delivered_on <= last.end)) return last;
  return periodOf(c.trips[c.trips.length - 1]?.delivered_on ?? todayIso, c.cycle);
}

// The invoice's date to start from: the period's last day, or later if a
// POD on it came in after that, and never after today (the same rule
// raise_period_invoice applies when none is given).
export function defaultIssueDate(periodEnd: string, podDays: (string | null)[], todayIso: string) {
  let d = periodEnd;
  for (const p of podDays) if (p && p > d) d = p;
  return d < todayIso ? d : todayIso;
}
