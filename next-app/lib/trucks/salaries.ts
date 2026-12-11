// A month's driver salaries, suggested truck by truck for the Reports
// page's "Driver salaries" (GET /api/truck-costs/salaries). A salary is a
// truck cost (driver_salary) naming the driver and the month it pays for.
//
// Who drove which truck comes from the month's trips: each day a trip was
// on the road (loading to delivery, or to today while it's running) counts
// for its truck and driver, once however many trips overlap.
//
//   - A driver on one truck all month: that truck carries the salary.
//   - A driver switched to another truck during the month: the salary is
//     split between the trucks by the days on each one's trips.
//   - A truck with no trips that month: its last driver, if that driver
//     is still with it (their latest trip was on it) and drove nothing
//     else this month -- a truck waiting for a load still pays its driver.
//     Otherwise the line is left for someone to fill in or skip.
//
// The amount is the driver's last recorded monthly salary (every truck's
// share added up); a line already recorded for the month is flagged and
// left unticked, so nothing is entered twice. Pure functions, so the
// rules can be checked on their own.

export type SalaryTrip = {
  truck_id: string | null;
  driver_id: string | null;
  status: string;
  actual_load_date: string | null;
  // The day it was delivered, on the company's calendar.
  delivered_on: string | null;
};

export type SalaryRow = {
  id: string;
  truck_id: string;
  driver_id: string | null;
  amount: number;
  currency: string;
  salary_month: string | null;
  incurred_on: string;
};

export type LastSalary = { amount: number; currency: string; month: string };

export type SalaryLine = {
  truckId: string;
  driverId: string | null;
  // Days on this truck's trips this month, and on every truck's.
  days: number;
  allDays: number;
  // only: the driver's one truck this month. split: one of several.
  // waiting: no trips this month, its driver still with it. none: no one
  // to suggest.
  basis: "only" | "split" | "waiting" | "none";
  amount: number | null;
  currency: string | null;
  // What's already recorded for this truck, driver and month.
  recorded: { amount: number; currency: string; incurred_on: string }[];
};

const MONTH = /^(\d{4})-(\d{2})$/;

// "2026-11" -> the month's first and last days.
export function monthBounds(month: string): { start: string; end: string } | null {
  const m = MONTH.exec(month);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { start: `${m[1]}-${m[2]}-01`, end: `${m[1]}-${m[2]}-${String(last).padStart(2, "0")}` };
}

// "2026-11" -> "November 2026".
export const monthName = (month: string, locale = "en-GB") =>
  new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month.slice(0, 7)}-01T00:00:00Z`));

// The month before the one a day falls in: "2026-12-05" -> "2026-11".
export function previousMonth(dayIso: string): string {
  const y = Number(dayIso.slice(0, 4));
  const m = Number(dayIso.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

// Salaries are paid at the end of the month: from the 20th the month to
// record is this one, before that the last one still to settle.
export function defaultSalaryMonth(todayIso: string): string {
  return Number(todayIso.slice(8, 10)) >= 20 ? todayIso.slice(0, 7) : previousMonth(todayIso);
}

// The day a month's salaries were paid, to start from: its last day, or
// today while that hasn't come.
export function salaryPayday(month: string, todayIso: string): string {
  const end = monthBounds(month)?.end ?? todayIso;
  return end < todayIso ? end : todayIso;
}

const RUNNING = new Set(["loading", "in_transit", "at_border"]);

// The days a trip was on the road within [start, end].
export function tripDaysIn(t: SalaryTrip, start: string, end: string, todayIso: string): string[] {
  if (!t.actual_load_date) return [];
  // Delivered: to that day. Still running: to today. Past delivery with
  // no delivery time logged: its loading day only.
  const last = t.delivered_on ?? (RUNNING.has(t.status) ? todayIso : t.actual_load_date);
  const from = t.actual_load_date > start ? t.actual_load_date : start;
  const to = last < end ? last : end;
  const days: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    days.push(d.toISOString().slice(0, 10));
    if (days.length > 400) break;
  }
  return days;
}

// Each driver's last monthly salary before `month`: every truck's share of
// it added up, in the currency most of it was paid in.
export function lastSalaries(rows: SalaryRow[], month: string): Map<string, LastSalary> {
  const start = `${month}-01`;
  const byDriver = new Map<string, { month: string; byCur: Map<string, number> }>();
  for (const r of rows) {
    if (!r.driver_id) continue;
    const m = (r.salary_month ?? `${r.incurred_on.slice(0, 7)}-01`).slice(0, 10);
    if (m >= start) continue;
    const cur = byDriver.get(r.driver_id);
    if (!cur || m > cur.month) byDriver.set(r.driver_id, { month: m, byCur: new Map([[r.currency, Number(r.amount)]]) });
    else if (m === cur.month) cur.byCur.set(r.currency, (cur.byCur.get(r.currency) ?? 0) + Number(r.amount));
  }
  const out = new Map<string, LastSalary>();
  for (const [driver, { month: m, byCur }] of byDriver) {
    const [currency, amount] = [...byCur.entries()].sort((a, b) => b[1] - a[1])[0];
    out.set(driver, { amount: Math.round(amount * 100) / 100, currency, month: m.slice(0, 7) });
  }
  return out;
}

export function suggestSalaries(input: {
  month: string;
  todayIso: string;
  // Trucks to offer, in the order to list them.
  trucks: { id: string }[];
  trips: SalaryTrip[];
  // Every driver salary on record (for the last amounts and this month's).
  salaries: SalaryRow[];
}): { lines: SalaryLine[]; last: Map<string, LastSalary> } {
  const { month, todayIso, trucks, trips, salaries } = input;
  const bounds = monthBounds(month);
  if (!bounds) return { lines: [], last: new Map() };
  const { start, end } = bounds;
  const last = lastSalaries(salaries, month);

  // Days on the road this month, per truck and driver.
  const pair = new Map<string, Map<string, Set<string>>>();
  const driverDays = new Map<string, Set<string>>();
  // Each truck's and each driver's latest trip loaded by the month's end.
  const latestOfTruck = new Map<string, SalaryTrip>();
  const latestOfDriver = new Map<string, SalaryTrip>();
  for (const t of trips) {
    if (!t.truck_id || !t.driver_id || !t.actual_load_date || t.status === "cancelled" || t.actual_load_date > end) continue;
    const lt = latestOfTruck.get(t.truck_id);
    if (!lt || t.actual_load_date > lt.actual_load_date!) latestOfTruck.set(t.truck_id, t);
    const ld = latestOfDriver.get(t.driver_id);
    if (!ld || t.actual_load_date > ld.actual_load_date!) latestOfDriver.set(t.driver_id, t);
    const days = tripDaysIn(t, start, end, todayIso);
    if (!days.length) continue;
    const drivers = pair.get(t.truck_id) ?? new Map<string, Set<string>>();
    const set = drivers.get(t.driver_id) ?? new Set<string>();
    for (const d of days) set.add(d);
    drivers.set(t.driver_id, set);
    pair.set(t.truck_id, drivers);
    const all = driverDays.get(t.driver_id) ?? new Set<string>();
    for (const d of days) all.add(d);
    driverDays.set(t.driver_id, all);
  }

  // A driver's days on each truck, for the split.
  const trucksOf = new Map<string, { truckId: string; days: number }[]>();
  for (const [truckId, drivers] of pair) {
    for (const [driverId, days] of drivers) {
      trucksOf.set(driverId, [...(trucksOf.get(driverId) ?? []), { truckId, days: days.size }]);
    }
  }
  // Each driver's salary shared across their trucks by days; the rounding
  // left over goes on the truck with the most days, so the parts add up.
  const share = new Map<string, number>();
  for (const [driverId, parts] of trucksOf) {
    const base = last.get(driverId);
    if (!base) continue;
    const total = parts.reduce((s, p) => s + p.days, 0);
    const sorted = [...parts].sort((a, b) => b.days - a.days || a.truckId.localeCompare(b.truckId));
    let given = 0;
    for (const p of sorted.slice(1)) {
      const a = Math.round((base.amount * p.days / total) * 100) / 100;
      share.set(`${p.truckId}:${driverId}`, a);
      given += a;
    }
    share.set(`${sorted[0].truckId}:${driverId}`, Math.round((base.amount - given) * 100) / 100);
  }

  const thisMonth = salaries.filter((r) => (r.salary_month ?? "").slice(0, 7) === month);
  const recordedFor = (truckId: string, driverId: string | null) =>
    thisMonth.filter((r) => r.truck_id === truckId && r.driver_id === driverId).map((r) => ({ amount: Number(r.amount), currency: r.currency, incurred_on: r.incurred_on }));

  const lines: SalaryLine[] = [];
  for (const { id: truckId } of trucks) {
    const drivers = pair.get(truckId);
    if (drivers?.size) {
      const ordered = [...drivers.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]));
      for (const [driverId, days] of ordered) {
        const allDays = driverDays.get(driverId)?.size ?? days.size;
        const split = (trucksOf.get(driverId)?.length ?? 1) > 1;
        const base = last.get(driverId);
        lines.push({
          truckId,
          driverId,
          days: days.size,
          allDays,
          basis: split ? "split" : "only",
          amount: base ? share.get(`${truckId}:${driverId}`) ?? null : null,
          currency: base?.currency ?? null,
          recorded: recordedFor(truckId, driverId),
        });
      }
      continue;
    }
    // No trips this month: its driver, if still with it and nowhere else.
    const t = latestOfTruck.get(truckId);
    const driverId = t?.driver_id ?? null;
    const still = driverId && latestOfDriver.get(driverId) === t && !driverDays.has(driverId);
    const base = still ? last.get(driverId!) : undefined;
    lines.push({
      truckId,
      driverId: still ? driverId : null,
      days: 0,
      allDays: 0,
      basis: still ? "waiting" : "none",
      amount: base?.amount ?? null,
      currency: base?.currency ?? null,
      recorded: still ? recordedFor(truckId, driverId) : [],
    });
  }
  // Anything recorded for the month that no line above covers, so it's seen.
  for (const r of thisMonth) {
    if (lines.some((l) => l.truckId === r.truck_id && l.driverId === r.driver_id)) continue;
    if (!trucks.some((t) => t.id === r.truck_id)) continue;
    lines.push({ truckId: r.truck_id, driverId: r.driver_id, days: 0, allDays: 0, basis: "none", amount: null, currency: null, recorded: recordedFor(r.truck_id, r.driver_id) });
  }
  return { lines, last };
}
