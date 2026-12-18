import { dayIn, today, truckName } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import type { BoardTrip, BootstrapPayload, TripCharge } from "@/lib/types";
import { CHARGE_LABEL } from "./charges";
import { CYCLE_LABEL, periodicByCustomer, periodLabel, periodOf, withAdvance, type PeriodCustomer } from "./periodic";

// Billing -> To invoice: everything still to invoice, in three groups.
//
//   ready    an invoice can be raised now: a trip's stages that are due
//            (lib/billing/paymentSchedule.ts), or a customer's month or
//            half month that has ended (lib/billing/periodic.ts)
//   waiting  delivered, but what's next needs the POD first
//   approval extra charges waiting for the customer's OK
//   coming   nothing to do yet: trips on the road, periods not over
//
// Extra charges (trip_charges) once agreed are ready: an Extra charges
// invoice for the trip, or -- for a customer billed by period, in USD -- on
// their period's invoice when one is ready.
//
// The band's figures add these up, so the two always agree.

export type WorkGroup = "ready" | "waiting" | "approval" | "coming";

export type WorkRow = {
  key: string;
  group: WorkGroup;
  // A customer billed monthly or bi-weekly (their period's invoice, or one
  // of its trips).
  periodic: boolean;
  tripId: string | null;
  customerId: string;
  customer: string;
  // A trip number (mono), or the period ("November 2026").
  title: string;
  mono: boolean;
  sub: string;
  truck: string;
  truckSub: string;
  when: string;
  whenSub: string;
  late: boolean;
  // The day it was delivered (a trip), for ordering.
  deliveredOn: string | null;
  due: string[];
  dueTone: "violet" | "blue" | "warn" | "plain";
  amount: number;
  currency: string;
  // What Raise opens with (RaiseDialog): "t:<trip>", "p:<customer>" (the
  // period that's ended), "pc:<customer>" (the current one, early) or
  // "x:<trip>:<currency>" (a trip's agreed extra charges).
  raiseKey: string | null;
  // Where the POD is marked received (the trip's documents).
  podHref: string | null;
  search: string;
};

export type BillingWork = {
  rows: WorkRow[];
  ready: WorkRow[];
  waiting: WorkRow[];
  approval: WorkRow[];
  coming: WorkRow[];
  readyAmount: number;
  waitingAmount: number;
  periodic: PeriodCustomer[];
};

const cents = (n: number) => Math.round(n * 100) / 100;

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

function dayAfter(day: string) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// A few names, then how many more: "DH-01, DH-02 +3".
function few(names: (string | null | undefined)[], max: number) {
  const list = [...new Set(names.filter((n): n is string => !!n && !!n.trim()))];
  return list.length > max ? `${list.slice(0, max).join(", ")} +${list.length - max}` : list.join(", ");
}

export function billingWork(data: BootstrapPayload, timeZone: string): BillingWork {
  const day = dayIn(timeZone);
  const todayIso = today(timeZone);
  const boardById = new Map(data.board.map((b) => [b.trip_id, b]));
  const billingOf = new Map(data.customers.map((c) => [c.id, c.billing]));
  const rows: WorkRow[] = [];

  const rig = (b: BoardTrip | undefined) => ({
    truck: b ? truckName(b.horse_reg, b.fleet_no) || "—" : "—",
    truckSub: b ? [b.trailer_reg ? `Trailer ${b.trailer_reg}` : null, b.driver].filter(Boolean).join(" · ") : "",
  });
  const findable = (b: BoardTrip | undefined) => (b ? [b.trip_no, b.fleet_no, b.horse_reg, b.trailer_reg, b.driver, b.route, b.origin, b.destination] : []);
  const podHref = (tripId: string) => `/docket?trip=${tripId}&tab=docs`;
  // Where a trip is, for one that hasn't been delivered.
  const where = (b: BoardTrip | undefined): [string, string] => {
    if (!b) return ["—", ""];
    const loaded = b.actual_load_date ? `loaded ${dayLabel(b.actual_load_date)}` : "";
    if (b.status === "loading") return ["Loading", b.actual_load_date ? `since ${dayLabel(b.actual_load_date)}` : ""];
    if (b.status === "at_border") return [`At ${b.last_border ?? "the border"}`, loaded];
    return ["In transit", b.last_border ? `last at ${b.last_border}` : loaded];
  };
  // A delivered trip: when, and its POD.
  const delivered = (b: BoardTrip): [string, string, boolean] => {
    const d = day(b.actual_delivery_at!);
    if (b.pod_received_at) return [dayLabel(d), `POD ${dayLabel(day(b.pod_received_at))}`, false];
    const n = daysBetween(d, todayIso);
    return [dayLabel(d), n > 0 ? `${n} day${n === 1 ? "" : "s"} without POD` : "POD not in yet", n > 0];
  };

  // Trips invoiced stage by stage (and the advances of customers billed by
  // period after an advance).
  for (const t of data.billable) {
    const b = boardById.get(t.trip_id);
    const raisable = t.milestones_due.filter((m) => m.raisable);
    const podHeld = t.milestones_due.filter((m) => m.blocked_reason === "awaiting_pod");
    const base = {
      periodic: false,
      tripId: t.trip_id,
      customerId: t.customer_id,
      customer: t.customer,
      title: t.trip_no,
      mono: true,
      sub: b ? `${b.origin} → ${b.destination}` : t.route,
      ...rig(b),
      podHref: null,
    };
    const search = [t.trip_no, t.customer, t.route, ...findable(b)].join(" ").toLowerCase();
    const deliveredOn = b?.actual_delivery_at ? day(b.actual_delivery_at) : null;
    if (raisable.length) {
      const [when, whenSub] = b?.actual_delivery_at ? delivered(b) : where(b);
      rows.push({
        ...base,
        key: `t:${t.trip_id}`,
        group: "ready",
        when,
        whenSub,
        late: false,
        deliveredOn,
        due: raisable.map((m) => m.label),
        dueTone: "violet",
        amount: cents(raisable.reduce((s, m) => s + m.amount_usd, 0)),
        currency: "USD",
        raiseKey: `t:${t.trip_id}`,
        search,
      });
    }
    if (podHeld.length && b?.actual_delivery_at) {
      const [when, whenSub, late] = delivered(b);
      rows.push({
        ...base,
        key: `w:${t.trip_id}`,
        group: "waiting",
        when,
        whenSub,
        late,
        deliveredOn,
        due: podHeld.map((m) => m.label),
        dueTone: "warn",
        amount: cents(podHeld.reduce((s, m) => s + m.amount_usd, 0)),
        currency: "USD",
        raiseKey: null,
        podHref: podHref(t.trip_id),
        search,
      });
    } else if (!raisable.length && !b?.actual_delivery_at && t.milestones_due.length) {
      const [when, whenSub] = where(b);
      const next = t.milestones_due[0];
      rows.push({
        ...base,
        key: `c:${t.trip_id}`,
        group: "coming",
        when,
        whenSub,
        late: false,
        deliveredOn: null,
        due: [next.requires_pod ? `${next.label}, with POD` : next.label],
        dueTone: "plain",
        amount: next.amount_usd,
        currency: "USD",
        raiseKey: null,
        search,
      });
    }
  }

  // Customers billed by period: a row for the period that has ended, one per
  // trip waiting on its POD, and the current period so far.
  const periodic = periodicByCustomer(data.periodic, todayIso);

  // Extra charges not invoiced yet, by trip. A customer billed by period
  // with a period ready takes their agreed USD charges on its invoice
  // (folded into that row); the rest are invoiced trip by trip.
  const open = data.charges.filter((ch) => !ch.invoice_id);
  const customerOf = (ch: TripCharge) => boardById.get(ch.trip_id)?.customer_id ?? "";
  const periodReady = new Set(periodic.filter((c) => c.duePeriod && c.due.length).map((c) => c.customer_id));
  const foldsIn = (ch: TripCharge) => !!ch.agreed_at && ch.currency === "USD" && periodReady.has(customerOf(ch));
  const folded = new Map<string, number>();
  const foldedCount = new Map<string, number>();
  for (const ch of open.filter(foldsIn)) {
    folded.set(customerOf(ch), (folded.get(customerOf(ch)) ?? 0) + Number(ch.amount));
    foldedCount.set(customerOf(ch), (foldedCount.get(customerOf(ch)) ?? 0) + 1);
  }
  for (const c of periodic) {
    const advance = withAdvance(billingOf.get(c.customer_id));
    const trucks = (ts: typeof c.trips) => ts.map((t) => boardById.get(t.trip_id));
    const periodSearch = (ts: typeof c.trips) => [c.customer, ...trucks(ts).flatMap(findable)].join(" ").toLowerCase();
    if (c.duePeriod && c.due.length) {
      const bs = trucks(c.due);
      const first = c.due[0].delivered_on;
      const last = c.due[c.due.length - 1].delivered_on;
      rows.push({
        key: `p:${c.customer_id}`,
        group: "ready",
        periodic: true,
        tripId: null,
        customerId: c.customer_id,
        customer: c.customer,
        title: periodLabel(c.duePeriod.start, c.duePeriod.end),
        mono: false,
        sub: `${CYCLE_LABEL[c.cycle]} · ${c.due.length} trip${c.due.length === 1 ? "" : "s"}${advance ? " · balances after advances" : ""}${foldedCount.get(c.customer_id) ? ` · ${foldedCount.get(c.customer_id)} extra charge${foldedCount.get(c.customer_id) === 1 ? "" : "s"}` : ""}`,
        truck: few(bs.map((b) => b?.fleet_no || b?.horse_reg), 4) || "—",
        truckSub: few(bs.map((b) => b?.driver), 3),
        when: first === last ? dayLabel(first) : `${dayLabel(first)} – ${dayLabel(last)}`,
        whenSub: c.due.length === 1 ? "POD in" : "all PODs in",
        late: false,
        deliveredOn: last,
        due: [c.cycle === "monthly" ? "Month ended" : "Period ended"],
        dueTone: "blue",
        amount: cents(c.dueAmount + (folded.get(c.customer_id) ?? 0)),
        currency: "USD",
        raiseKey: `p:${c.customer_id}`,
        podHref: null,
        search: periodSearch(c.due),
      });
    }
    for (const t of c.waiting) {
      const b = boardById.get(t.trip_id);
      const n = daysBetween(t.delivered_on, todayIso);
      rows.push({
        key: `pw:${t.trip_id}`,
        group: "waiting",
        periodic: true,
        tripId: t.trip_id,
        customerId: c.customer_id,
        customer: c.customer,
        title: b?.trip_no ?? "Trip",
        mono: true,
        sub: b ? `${b.origin} → ${b.destination}` : "",
        ...rig(b),
        when: dayLabel(t.delivered_on),
        whenSub: n > 0 ? `${n} day${n === 1 ? "" : "s"} without POD` : "POD not in yet",
        late: n > 0,
        deliveredOn: t.delivered_on,
        due: [`${CYCLE_LABEL[c.cycle]} invoice`],
        dueTone: "warn",
        amount: t.remaining,
        currency: "USD",
        raiseKey: null,
        podHref: podHref(t.trip_id),
        search: [c.customer, ...findable(b)].join(" ").toLowerCase(),
      });
    }
    if (c.current.length) {
      const now = periodOf(todayIso, c.cycle);
      const bs = trucks(c.current);
      rows.push({
        key: `pc:${c.customer_id}`,
        group: "coming",
        periodic: true,
        tripId: null,
        customerId: c.customer_id,
        customer: c.customer,
        title: `${periodLabel(now.start, now.end)}, so far`,
        mono: false,
        sub: `${CYCLE_LABEL[c.cycle]} · ${c.current.length} trip${c.current.length === 1 ? "" : "s"} delivered`,
        truck: few(bs.map((b) => b?.fleet_no || b?.horse_reg), 4) || "—",
        truckSub: few(bs.map((b) => b?.driver), 3),
        when: `${c.cycle === "monthly" ? "Month" : "Period"} ends ${dayLabel(now.end)}`,
        whenSub: "",
        late: false,
        deliveredOn: null,
        due: [`Invoice from ${dayLabel(dayAfter(now.end))}`],
        dueTone: "plain",
        amount: cents(c.current.reduce((s, t) => s + t.remaining, 0)),
        currency: "USD",
        raiseKey: `pc:${c.customer_id}`,
        podHref: null,
        search: periodSearch(c.current),
      });
    }
  }

  // A trip's extra charges: agreed ones ready to invoice (a row per
  // currency), and those waiting for the customer's OK.
  const byTrip = new Map<string, TripCharge[]>();
  for (const ch of open) byTrip.set(ch.trip_id, [...(byTrip.get(ch.trip_id) ?? []), ch]);
  for (const [tripId, chs] of byTrip) {
    const b = boardById.get(tripId);
    if (!b) continue;
    const base = {
      periodic: false,
      tripId,
      customerId: b.customer_id,
      customer: b.customer,
      title: b.trip_no,
      mono: true,
      ...rig(b),
      deliveredOn: b.actual_delivery_at ? day(b.actual_delivery_at) : null,
      search: [b.customer, "extra charges", ...findable(b)].join(" ").toLowerCase(),
    };
    const kinds = (list: TripCharge[]) => [...new Set(list.map((ch) => CHARGE_LABEL[ch.kind]))];
    const latest = (list: TripCharge[]) => list.map((ch) => ch.incurred_on ?? ch.created_at.slice(0, 10)).sort().at(-1) ?? "";
    const agreed = chs.filter((ch) => ch.agreed_at && !foldsIn(ch));
    for (const cur of [...new Set(agreed.map((ch) => ch.currency))]) {
      const list = agreed.filter((ch) => ch.currency === cur);
      rows.push({
        ...base,
        key: `x:${tripId}:${cur}`,
        group: "ready",
        sub: `Extra charges · ${b.origin} → ${b.destination}`,
        when: dayLabel(latest(list)),
        whenSub: `${list.length} agreed`,
        late: false,
        due: kinds(list),
        dueTone: "violet",
        amount: cents(list.reduce((s, ch) => s + Number(ch.amount), 0)),
        currency: cur,
        raiseKey: `x:${tripId}:${cur}`,
        podHref: null,
      });
    }
    const pending = chs.filter((ch) => !ch.agreed_at);
    if (pending.length) {
      const curs = [...new Set(pending.map((ch) => ch.currency))];
      rows.push({
        ...base,
        key: `o:${tripId}`,
        group: "approval",
        sub: `Extra charges · ${b.origin} → ${b.destination}`,
        when: dayLabel(latest(pending)),
        whenSub: `${pending.length} waiting`,
        late: false,
        due: kinds(pending),
        dueTone: "warn",
        amount: cents(pending.filter((ch) => ch.currency === curs[0]).reduce((s, ch) => s + Number(ch.amount), 0)),
        currency: curs[0],
        raiseKey: null,
        podHref: `/docket?trip=${tripId}&tab=charges`,
      });
    }
  }

  const ready = rows.filter((r) => r.group === "ready");
  const waiting = rows
    .filter((r) => r.group === "waiting")
    // Longest without its POD first.
    .sort((a, b) => (a.deliveredOn ?? "").localeCompare(b.deliveredOn ?? ""));
  const approval = rows.filter((r) => r.group === "approval");
  const coming = rows.filter((r) => r.group === "coming");
  return {
    rows,
    ready,
    waiting,
    approval,
    coming,
    // In USD (the band's figures); an extra charge in another currency is
    // left out of the sum.
    readyAmount: cents(ready.filter((r) => r.currency === "USD").reduce((s, r) => s + r.amount, 0)),
    waitingAmount: cents(waiting.reduce((s, r) => s + r.amount, 0)),
    periodic,
  };
}
