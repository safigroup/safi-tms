import type { TripAllocation, TripCost } from "@/lib/types";

export type StatementRow =
  | { kind: "allocation"; date: string; debit: number; credit: 0; balance: number; allocation: TripAllocation }
  | { kind: "cost"; date: string; debit: 0; credit: number; balance: number; cost: TripCost };

export type TripStatement = {
  rows: StatementRow[];
  allocated: number;
  spent: number;
  balance: number;
};

const cents = (n: number) => Math.round(n * 100) / 100;

// Who paid, for the costs that go through a cashbook account instead of the
// trip's funds. The same three the Cashbook accepts (cash_link_guard): any
// other cost -- driver float, or nothing said -- was paid out of the money
// allocated to the trip, which already left an account when it was allocated.
const PAID_FROM_AN_ACCOUNT = new Set(["office", "agent", "card"]);
export const paidFromTripFunds = (c: Pick<TripCost, "paid_by">) => !PAID_FROM_AN_ACCOUNT.has(c.paid_by ?? "");

// A trip's funds statement: money allocated to it (cash to the driver, a
// trip advance) as debits, and the costs paid out of that money as credits,
// in date order with a running balance -- positive is still to be
// accounted for, negative is spent beyond what was allocated. Costs paid by
// the office, an agent or card aren't drawn from the allocation, so they're
// left out here (they're in the trip's cost list and its margin). Shared by
// the Docket and the printed trip ledger so the two can never disagree.
// Allocations sort ahead of costs on the same day, so a day's funding is in
// place before that day's spending draws on it.
export function buildTripStatement(allocations: TripAllocation[], allCosts: TripCost[]): TripStatement {
  const costs = allCosts.filter(paidFromTripFunds);
  const entries = [
    ...allocations.map((a) => ({ kind: "allocation" as const, date: a.allocated_on, amount: Number(a.amount_usd), allocation: a })),
    ...costs.map((c) => ({ kind: "cost" as const, date: c.incurred_on, amount: Number(c.amount_usd), cost: c })),
  ].sort((x, y) => x.date.localeCompare(y.date) || (x.kind === y.kind ? 0 : x.kind === "allocation" ? -1 : 1));

  let balance = 0;
  const rows: StatementRow[] = entries.map((e) => {
    if (e.kind === "allocation") {
      balance = cents(balance + e.amount);
      return { kind: "allocation", date: e.date, debit: e.amount, credit: 0, balance, allocation: e.allocation };
    }
    balance = cents(balance - e.amount);
    return { kind: "cost", date: e.date, debit: 0, credit: e.amount, balance, cost: e.cost };
  });

  const allocated = cents(allocations.reduce((s, a) => s + Number(a.amount_usd), 0));
  const spent = cents(costs.reduce((s, c) => s + Number(c.amount_usd), 0));
  return { rows, allocated, spent, balance: cents(allocated - spent) };
}
