import { monthBounds, previousMonth } from "@/lib/trucks/salaries";

// Monthly billing: a customer billed monthly gets one invoice a month with a
// line per trip (raise_monthly_invoice), instead of an invoice per trip per
// payment milestone. Shared by the Billing page, the Overview, the Board and
// the sidebar's count, so they all agree on what's due.
//
//   per_trip         an invoice per milestone per trip, as before
//   monthly          everything on the monthly invoice
//   monthly_advance  advances (milestones that don't need the POD) still
//                    raised trip by trip; the balance on the monthly invoice

export type BillingCycle = "per_trip" | "monthly" | "monthly_advance";

export const BILLING_CYCLES: BillingCycle[] = ["per_trip", "monthly", "monthly_advance"];

export const BILLING_LABEL: Record<BillingCycle, string> = {
  per_trip: "Per trip",
  monthly: "Monthly, all at month end",
  monthly_advance: "Monthly, advance on loading per trip",
};

export const isMonthly = (b: string | null | undefined) => b === "monthly" || b === "monthly_advance";

// A delivered trip of a monthly-billed customer with money still to invoice.
// delivered_on is the company's calendar day; month is its "YYYY-MM".
export type MonthlyTrip = {
  trip_id: string;
  customer_id: string;
  customer: string;
  revenue: number;
  // Already on a live invoice (an advance, or an earlier part).
  invoiced: number;
  // What the monthly invoice would bill: revenue less invoiced.
  remaining: number;
  pod_in_hand: boolean;
  delivered_on: string;
  pod_on: string | null;
};

export const monthOf = (day: string) => day.slice(0, 7);

// "2026-11" -> "2026-11-01", the form the database takes.
export const monthStart = (month: string) => `${month}-01`;

export const monthEnd = (month: string) => monthBounds(month)?.end ?? `${month}-28`;

// A month's invoice is due once the month is over: trips delivered before
// this month, with the POD in hand.
export function isDue(t: MonthlyTrip, todayIso: string) {
  return t.pod_in_hand && t.delivered_on < `${monthOf(todayIso)}-01`;
}

export type MonthlyCustomer = {
  customer_id: string;
  customer: string;
  trips: MonthlyTrip[];
  // The latest finished month with something ready, which Billing opens on.
  dueMonth: string | null;
  due: MonthlyTrip[];
  dueAmount: number;
  waiting: MonthlyTrip[];
  waitingAmount: number;
  // Delivered this month with the POD in hand: can be invoiced early.
  thisMonth: MonthlyTrip[];
};

const sum = (ts: MonthlyTrip[]) => Math.round(ts.reduce((s, t) => s + t.remaining, 0) * 100) / 100;

export function monthlyByCustomer(trips: MonthlyTrip[], todayIso: string): MonthlyCustomer[] {
  const by = new Map<string, MonthlyTrip[]>();
  for (const t of trips) by.set(t.customer_id, [...(by.get(t.customer_id) ?? []), t]);
  return [...by.values()]
    .map((ts) => {
      const sorted = ts.slice().sort((a, b) => a.delivered_on.localeCompare(b.delivered_on));
      const due = sorted.filter((t) => isDue(t, todayIso));
      const waiting = sorted.filter((t) => !t.pod_in_hand);
      return {
        customer_id: sorted[0].customer_id,
        customer: sorted[0].customer,
        trips: sorted,
        dueMonth: due.length ? monthOf(due[due.length - 1].delivered_on) : null,
        due,
        dueAmount: sum(due),
        waiting,
        waitingAmount: sum(waiting),
        thisMonth: sorted.filter((t) => t.pod_in_hand && !isDue(t, todayIso)),
      };
    })
    .sort((a, b) => b.dueAmount - a.dueAmount || a.customer.localeCompare(b.customer));
}

// The month Billing offers first for a customer: the latest finished month
// with trips ready, else last month, else the latest month with deliveries.
export function defaultMonth(c: MonthlyCustomer, todayIso: string): string {
  if (c.dueMonth) return c.dueMonth;
  const last = previousMonth(todayIso);
  if (c.trips.some((t) => monthOf(t.delivered_on) <= last)) return last;
  return monthOf(c.trips[c.trips.length - 1]?.delivered_on ?? todayIso);
}

// The invoice's date to start from: the month's last day, or later if a
// POD on it came in after that, and never after today (the same rule
// raise_monthly_invoice applies when none is given).
export function defaultIssueDate(month: string, podDays: (string | null)[], todayIso: string) {
  let d = monthEnd(month);
  for (const p of podDays) if (p && p > d) d = p;
  return d < todayIso ? d : todayIso;
}
