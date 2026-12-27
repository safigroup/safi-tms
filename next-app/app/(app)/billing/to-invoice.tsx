"use client";

import Link from "next/link";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { m2, today } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { t as tr, type PrintLang } from "@/lib/print/translations";
import {
  CYCLE_LABEL,
  defaultIssueDate,
  defaultPeriod,
  periodLabel,
  periodOf,
  type PeriodCustomer,
  type PeriodTrip,
} from "@/lib/billing/periodic";
import type { BillingWork, WorkRow } from "@/lib/billing/work";
import { CHARGE_LABEL, chargeLineText } from "@/lib/billing/charges";
import type { BootstrapPayload, TripCharge } from "@/lib/types";
import { BillDialog } from "./dialog";
import { InvoicePreview, type InvoiceDetail, type LineTrip, type TripStage } from "./document";

const cents = (n: number) => Math.round(n * 100) / 100;

function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// The tab: Ready now (tick several, or Raise one), Waiting on POD, Coming up.

type Kind = "all" | "trip" | "period";

export function ToInvoiceTab({
  work,
  canWrite,
  canAgree,
  onRaise,
  onAgree,
}: {
  work: BillingWork;
  canWrite: boolean;
  // Who can record the customer's OK for extra charges (CAN_RECORD_CHARGES).
  canAgree: boolean;
  onRaise: (keys: string[]) => void;
  onAgree: (tripId: string) => void;
}) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [ticked, setTicked] = useState<Set<string>>(new Set());

  const needle = q.trim().toLowerCase();
  const match = (r: WorkRow) => (kind === "all" || (kind === "period") === r.periodic) && (!needle || r.search.includes(needle));
  const ready = work.ready.filter(match);
  const waiting = work.waiting.filter(match);
  const approval = work.approval.filter(match);
  const coming = work.coming.filter(match);
  const tickedRows = work.ready.filter((r) => ticked.has(r.key) && r.raiseKey);
  // In USD; extra charges in another currency are named on their own rows.
  const tickedAmount = cents(tickedRows.filter((r) => r.currency === "USD").reduce((s, r) => s + r.amount, 0));
  const allTicked = ready.length > 0 && ready.every((r) => ticked.has(r.key));

  function tick(key: string) {
    setTicked((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  function tickAll() {
    setTicked((s) => {
      const n = new Set(s);
      for (const r of ready) {
        if (allTicked) n.delete(r.key);
        else n.add(r.key);
      }
      return n;
    });
  }

  const kinds: [Kind, string, number][] = [
    ["all", "All", work.ready.length],
    ["trip", "Per trip", work.ready.filter((r) => !r.periodic).length],
    ["period", "Monthly / bi-weekly", work.ready.filter((r) => r.periodic).length],
  ];
  const nothing = !work.rows.length;

  return (
    <div className="bl-stack">
      <section className="panel bl-panel" aria-labelledby="blReady">
        <div className="rec-tools">
          <h2 id="blReady" className="bl-h">Ready now</h2>
          <label className="rec-sr" htmlFor="blSearch">Search what&apos;s to invoice</label>
          <input id="blSearch" type="search" placeholder="Search trip, customer, plate or driver" value={q} onChange={(e) => setQ(e.target.value)} />
          {work.periodic.length ? (
            <div className="rec-filters" role="group" aria-label="Show">
              {kinds.map(([k, label, n]) => (
                <button key={k} type="button" className={"chip" + (kind === k ? " on" : "")} aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {label}<span className="c">{n}</span>
                </button>
              ))}
            </div>
          ) : null}
          {canWrite ? (
            <button type="button" className="rec-btn main bl-raise-n" disabled={!tickedRows.length} onClick={() => onRaise(tickedRows.map((r) => r.raiseKey!))}>
              {tickedRows.length ? `Raise ${tickedRows.length} ticked · ${m2(tickedAmount)}` : "Tick to raise several"}
            </button>
          ) : null}
        </div>
        <WorkTable
          rows={ready}
          whenLabel="Delivered"
          dueLabel="What's due"
          empty={nothing ? "Nothing to invoice: every delivered trip is invoiced." : needle || kind !== "all" ? "Nothing ready matches." : "Nothing ready to invoice right now."}
          tick={canWrite ? { on: ticked, toggle: tick, all: allTicked, toggleAll: tickAll } : null}
          action={(r) =>
            canWrite && r.raiseKey ? (
              <button type="button" className="rec-edit" onClick={(e) => { e.stopPropagation(); onRaise([r.raiseKey!]); }}>Raise</button>
            ) : null
          }
          onRow={canWrite ? (r) => r.raiseKey && onRaise([r.raiseKey]) : undefined}
        />
      </section>

      {waiting.length ? (
        <section className="panel bl-panel" aria-labelledby="blWaiting">
          <div className="rec-tools">
            <h2 id="blWaiting" className="bl-h">Waiting on POD</h2>
            <span className="bl-note">Delivered, but what&apos;s next can&apos;t be invoiced until the POD is in. Mark it received on the trip&apos;s documents.</span>
          </div>
          <WorkTable
            rows={waiting}
            whenLabel="Delivered"
            dueLabel="Then due"
            empty=""
            action={(r) => (r.podHref ? <Link className="rec-edit bl-pod" href={r.podHref} onClick={(e) => e.stopPropagation()}>Add POD</Link> : null)}
          />
        </section>
      ) : null}

      {approval.length ? (
        <section className="panel bl-panel" aria-labelledby="blApproval">
          <div className="rec-tools">
            <h2 id="blApproval" className="bl-h">Waiting for the customer&apos;s OK</h2>
            <span className="bl-note">Extra charges not in the agreed freight. Once the customer agrees, they move to Ready now.</span>
          </div>
          <WorkTable
            rows={approval}
            whenLabel="Recorded"
            dueLabel="Charges"
            empty=""
            action={(r) =>
              canAgree && r.tripId ? (
                <button type="button" className="rec-edit" onClick={(e) => { e.stopPropagation(); onAgree(r.tripId!); }}>Customer agreed</button>
              ) : r.podHref ? (
                <Link className="rec-edit" href={r.podHref} onClick={(e) => e.stopPropagation()}>Open</Link>
              ) : null
            }
          />
        </section>
      ) : null}

      {coming.length ? (
        <section className="panel bl-panel bl-soon" aria-labelledby="blComing">
          <div className="rec-tools">
            <h2 id="blComing" className="bl-h">Coming up</h2>
            <span className="bl-note">Nothing to do yet: trips on the road, and months or half-months that haven&apos;t ended.</span>
          </div>
          <WorkTable
            rows={coming}
            whenLabel="Where it is"
            dueLabel="Next"
            empty=""
            action={(r) =>
              canWrite && r.raiseKey ? (
                <button type="button" className="rec-edit" onClick={(e) => { e.stopPropagation(); onRaise([r.raiseKey!]); }}>Raise early</button>
              ) : null
            }
          />
        </section>
      ) : null}
    </div>
  );
}

function WorkTable({
  rows,
  whenLabel,
  dueLabel,
  empty,
  tick,
  action,
  onRow,
}: {
  rows: WorkRow[];
  whenLabel: string;
  dueLabel: string;
  empty: string;
  tick?: { on: Set<string>; toggle: (key: string) => void; all: boolean; toggleAll: () => void } | null;
  action: (r: WorkRow) => ReactNode;
  onRow?: (r: WorkRow) => void;
}) {
  return (
    <div className="rec-scroll">
      <table className="rec-table bl-table">
        <thead>
          <tr>
            <th scope="col" style={{ width: "20%" }}>
              {tick && rows.length ? (
                <label className="bl-tick">
                  <input type="checkbox" checked={tick.all} onChange={tick.toggleAll} aria-label="Tick every row" />
                  Trip
                </label>
              ) : "Trip"}
            </th>
            <th scope="col" style={{ width: "16%" }}>Customer</th>
            <th scope="col" style={{ width: "19%" }}>Truck &amp; driver</th>
            <th scope="col" style={{ width: "12%" }}>{whenLabel}</th>
            <th scope="col" style={{ width: "15%" }}>{dueLabel}</th>
            <th scope="col" style={{ width: "11%", textAlign: "right" }}>Amount</th>
            <th scope="col" style={{ width: "7%" }}><span className="rec-sr">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <tr key={r.key} className={onRow && r.raiseKey ? "go" : undefined} onClick={onRow && r.raiseKey ? () => onRow(r) : undefined}>
                <td>
                  {tick ? (
                    <label className="bl-tick" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={tick.on.has(r.key)} onChange={() => tick.toggle(r.key)} aria-label={`Tick ${r.title}, ${r.customer}`} />
                      <span className={"rec-a" + (r.mono ? " bl-mono" : "")}>{r.title}</span>
                    </label>
                  ) : (
                    <div className={"rec-a" + (r.mono ? " bl-mono" : "")}>{r.title}</div>
                  )}
                  {r.sub ? <div className="rec-b">{r.sub}</div> : null}
                </td>
                <td data-label="Customer"><div className="rec-a">{r.customer}</div></td>
                <td data-label="Truck & driver">
                  <div className="rec-a">{r.truck}</div>
                  {r.truckSub ? <div className="rec-b">{r.truckSub}</div> : null}
                </td>
                <td data-label={whenLabel}>
                  <div className="rec-a">{r.when}</div>
                  {r.whenSub ? <div className={"rec-b" + (r.late ? " bl-late" : "")}>{r.whenSub}</div> : null}
                </td>
                <td data-label={dueLabel}>
                  <div className="bl-pills">
                    {r.due.map((d) => <span key={d} className={"pill " + (r.dueTone === "plain" ? "bl-plain" : r.dueTone === "blue" ? "bl-blue" : r.dueTone)}>{d}</span>)}
                  </div>
                </td>
                <td data-label="Amount" style={{ textAlign: "right" }}><span className="rec-num">{m2(r.amount, r.currency)}</span></td>
                <td className="rec-act">{action(r)}</td>
              </tr>
            ))
          ) : (
            <tr className="bl-empty"><td colSpan={7}>{empty}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The Raise pop-up: each invoice that will be raised, shown as it will print,
// with its issue date; raised one after another (POST /api/invoices/raise for
// a trip's stage, /api/invoices/period for a customer's month or half month).

type TripDraft = { key: string; kind: "trip"; tripId: string; seq: number; on: boolean; issuedOn: string };
// A customer's period; chargeOff: their agreed extra charges left off it.
type PeriodDraft = { key: string; kind: "period"; customerId: string; start: string; off: string[]; chargeOff: string[]; on: boolean; issuedOn: string | null };
// A trip's agreed extra charges in one currency; off: those left off.
type ChargesDraft = { key: string; kind: "charges"; tripId: string; currency: string; off: string[]; on: boolean; issuedOn: string };
type Draft = TripDraft | PeriodDraft | ChargesDraft;

function makeDrafts(keys: string[], data: BootstrapPayload, periodic: PeriodCustomer[], todayIso: string): Draft[] {
  const out: Draft[] = [];
  for (const k of keys) {
    const at = k.indexOf(":");
    const kind = k.slice(0, at);
    const id = k.slice(at + 1);
    if (kind === "t") {
      const trip = data.billable.find((t) => t.trip_id === id);
      for (const m of trip?.milestones_due.filter((x) => x.raisable) ?? []) {
        out.push({ key: `t:${id}:${m.seq}`, kind: "trip", tripId: id, seq: m.seq, on: true, issuedOn: todayIso });
      }
    } else if (kind === "p" || kind === "pc") {
      const c = periodic.find((x) => x.customer_id === id);
      if (!c || out.some((d) => d.kind === "period" && d.customerId === id)) continue;
      const start = kind === "p" ? defaultPeriod(c, todayIso).start : periodOf(todayIso, c.cycle).start;
      out.push({ key: `p:${id}`, kind: "period", customerId: id, start, off: [], chargeOff: [], on: true, issuedOn: null });
    } else if (kind === "x") {
      // "x:<trip>:<currency>"
      const cut = id.lastIndexOf(":");
      out.push({ key: k, kind: "charges", tripId: id.slice(0, cut), currency: id.slice(cut + 1), off: [], on: true, issuedOn: todayIso });
    }
  }
  return out;
}

// One customer's period as the pop-up shows it: the trips ready for it
// (delivered by its end, POD in hand), those still waiting on a POD, and
// those delivered after it.
function periodView(c: PeriodCustomer, start: string, off: string[], todayIso: string) {
  const period = periodOf(start, c.cycle);
  const upTo = c.trips.filter((t) => t.delivered_on <= period.end);
  const ready = upTo.filter((t) => t.pod_in_hand);
  const ticked = ready.filter((t) => !off.includes(t.trip_id));
  const latestPod = ticked.reduce<string | null>((d, t) => (t.pod_on && (!d || t.pod_on > d) ? t.pod_on : d), null);
  return {
    period,
    label: periodLabel(period.start, period.end),
    ready,
    waiting: upTo.filter((t) => !t.pod_in_hand),
    later: c.trips.filter((t) => t.delivered_on > period.end),
    ticked,
    total: cents(ticked.reduce((s, t) => s + t.remaining, 0)),
    suggested: defaultIssueDate(period.end, ticked.map((t) => t.pod_on), todayIso),
    latestPod,
    current: periodOf(todayIso, c.cycle).start,
    starts: [...new Set([start, ...c.trips.map((t) => periodOf(t.delivered_on, c.cycle).start)])].sort().reverse(),
  };
}

type Resolved = {
  d: Draft;
  title: string;
  customer: string;
  what: string;
  amount: number;
  currency: string;
  issued: string;
  // Why it can't be raised as it stands.
  problem: string | null;
  detail: InvoiceDetail;
};

export function RaiseDialog({
  keys,
  data,
  periodic,
  onClose,
  onRaised,
  onRefresh,
}: {
  keys: string[];
  data: BootstrapPayload;
  periodic: PeriodCustomer[];
  onClose: () => void;
  // Everything raised: the new invoices' ids (the page opens them).
  onRaised: (ids: string[]) => Promise<void>;
  // Some raised, then one refused: the data is reloaded, the rest stay here.
  onRefresh: () => Promise<void>;
}) {
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const [drafts, setDrafts] = useState<Draft[]>(() => makeDrafts(keys, data, periodic, todayIso));
  const [done, setDone] = useState<Set<string>>(new Set());
  const [selKey, setSelKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const raising = useRef(false);

  const boardById = useMemo(() => new Map(data.board.map((b) => [b.trip_id, b])), [data.board]);
  const customerById = useMemo(() => new Map(data.customers.map((c) => [c.id, c])), [data.customers]);

  const firstCustomer = (() => {
    const d = drafts[0];
    if (!d) return null;
    const cid =
      d.kind === "trip"
        ? data.billable.find((t) => t.trip_id === d.tripId)?.customer_id
        : d.kind === "charges"
          ? boardById.get(d.tripId)?.customer_id
          : d.customerId;
    return cid ? customerById.get(cid) : null;
  })();
  const [lang, setLang] = useState<PrintLang>(firstCustomer?.country === "CD" ? "fr" : "en");

  const lineTrip = (tripId: string, invoicedBefore: number, account: TripStage[], revenue: number): LineTrip => {
    const b = boardById.get(tripId);
    return {
      trip_id: tripId,
      trip_no: b?.trip_no ?? "",
      origin: b?.origin ?? "",
      destination: b?.destination ?? "",
      fleet_no: b?.fleet_no ?? null,
      horse_reg: b?.horse_reg ?? null,
      trailer_reg: b?.trailer_reg ?? null,
      driver: b?.driver ?? null,
      commodity: b?.commodity ?? null,
      container_no: b?.container_no ?? null,
      customer_ref: b?.customer_ref ?? null,
      actual_load_date: b?.actual_load_date ?? null,
      actual_delivery_at: b?.actual_delivery_at ?? null,
      revenue_usd: revenue,
      invoiced_before: invoicedBefore,
      account,
    };
  };
  const invoiceHead = (customerId: string, type: string, amount: number, issued: string, period: { start: string; end: string } | null, currency = "USD"): InvoiceDetail["invoice"] => {
    const c = customerById.get(customerId);
    return {
      id: "",
      invoice_no: tr(lang, "number_on_raising"),
      invoice_type: type,
      currency,
      subtotal: amount,
      total_due: amount,
      issued_on: issued,
      due_on: addDays(issued, Number(c?.payment_days ?? 0)),
      period_start: period?.start ?? null,
      period_end: period?.end ?? null,
      customers: c ? { name: c.name, country: c.country, tpin: c.tpin ?? null, contact_email: c.contact_email ?? null, payment_terms: c.payment_terms ?? null } : null,
    };
  };

  // A trip's agreed extra charges in a draft's currency, and a customer's
  // agreed USD ones (for their period's invoice), not invoiced yet.
  const chargesFor = (d: ChargesDraft) => data.charges.filter((ch) => ch.trip_id === d.tripId && ch.agreed_at && !ch.invoice_id && ch.currency === d.currency);
  const periodCharges = (customerId: string) =>
    data.charges.filter((ch) => ch.agreed_at && !ch.invoice_id && ch.currency === "USD" && boardById.get(ch.trip_id)?.customer_id === customerId);
  const chargeLine = (ch: TripCharge) => ({
    trip_id: null,
    charge_id: ch.id,
    charge_trip_id: ch.trip_id,
    description: chargeLineText(ch, boardById.get(ch.trip_id)?.trip_no ?? ""),
    quantity: Number(ch.quantity),
    unit_price: Number(ch.unit_price),
    line_total: Number(ch.amount),
  });

  // Each draft as it stands now: from the shared data, so after a refresh a
  // stage already raised drops out.
  const resolved: Resolved[] = drafts
    .filter((d) => !done.has(d.key))
    .map((d): Resolved | null => {
      if (d.kind === "trip") {
        const trip = data.billable.find((t) => t.trip_id === d.tripId);
        const m = trip?.milestones_due.find((x) => x.seq === d.seq);
        if (!trip || !m) return null;
        const b = boardById.get(trip.trip_id);
        // The trip's invoices so far (per-trip ones name it alone), for its account.
        const earlier = data.ar
          .filter((i) => i.status !== "cancelled" && !i.period_start && i.trips === trip.trip_no)
          .sort((a, b2) => a.issued_on.localeCompare(b2.issued_on));
        const account: TripStage[] = [
          ...earlier.map((i) => ({
            invoice_id: i.id,
            invoice_no: i.invoice_no,
            stage: i.invoice_type,
            issued_on: i.issued_on,
            status: i.status,
            amount: Number(i.total_due),
            received: Number(i.paid),
            last_paid_on: null,
            this_invoice: false,
          })),
          { invoice_id: "new", invoice_no: tr(lang, "number_on_raising"), stage: m.label, issued_on: d.issuedOn, status: "issued", amount: m.amount_usd, received: 0, last_paid_on: null, this_invoice: true },
        ];
        const before = cents(earlier.reduce((s, i) => s + Number(i.total_due), 0));
        return {
          d,
          title: trip.trip_no,
          customer: trip.customer,
          what: `${m.label}${b ? ` · ${b.fleet_no || b.horse_reg || ""}` : ""}`,
          amount: m.amount_usd,
          currency: "USD",
          issued: d.issuedOn,
          problem: !m.raisable ? "This stage can't be invoiced yet." : !d.issuedOn ? "Pick the issue date." : null,
          detail: {
            invoice: invoiceHead(trip.customer_id, m.label, m.amount_usd, d.issuedOn, null),
            lines: [{ trip_id: trip.trip_id, description: `${trip.trip_no} — ${trip.route} (${m.label})`, quantity: 1, unit_price: m.amount_usd, line_total: m.amount_usd }],
            trips: { [trip.trip_id]: lineTrip(trip.trip_id, before, account, Number(trip.revenue_usd)) },
            payments: [],
            removedPayments: [],
          },
        };
      }
      if (d.kind === "charges") {
        const b = boardById.get(d.tripId);
        const chs = chargesFor(d);
        if (!b || !chs.length) return null;
        const ticked = chs.filter((ch) => !d.off.includes(ch.id));
        const amount = cents(ticked.reduce((s, ch) => s + Number(ch.amount), 0));
        return {
          d,
          title: b.trip_no,
          customer: b.customer,
          what: `Extra charges · ${ticked.length}`,
          amount,
          currency: d.currency,
          issued: d.issuedOn,
          problem: !ticked.length ? "Tick at least one extra charge." : !d.issuedOn ? "Pick the issue date." : null,
          detail: {
            invoice: invoiceHead(b.customer_id, "extra_charges", amount, d.issuedOn, null, d.currency),
            lines: ticked.map(chargeLine),
            trips: { [d.tripId]: lineTrip(d.tripId, 0, [], Number(b.revenue_usd)) },
            payments: [],
            removedPayments: [],
          },
        };
      }
      const c = periodic.find((x) => x.customer_id === d.customerId);
      if (!c) return null;
      const v = periodView(c, d.start, d.off, todayIso);
      const issued = d.issuedOn ?? v.suggested;
      const byDelivery = v.ticked.slice().sort((a, b) => a.delivered_on.localeCompare(b.delivered_on));
      // The customer's agreed extra charges (in USD) go on it too.
      const extras = periodCharges(c.customer_id).filter((ch) => !d.chargeOff.includes(ch.id));
      const total = cents(v.total + extras.reduce((s, ch) => s + Number(ch.amount), 0));
      const chargeTrips = extras.map((ch) => ch.trip_id).filter((id) => !byDelivery.some((t) => t.trip_id === id));
      return {
        d,
        title: v.label,
        customer: c.customer,
        what: `${CYCLE_LABEL[c.cycle]} · ${v.ticked.length} trip${v.ticked.length === 1 ? "" : "s"}${extras.length ? ` · ${extras.length} extra charge${extras.length === 1 ? "" : "s"}` : ""}`,
        amount: total,
        currency: "USD",
        issued,
        problem: !v.ticked.length ? "Tick at least one trip." : !issued ? "Pick the issue date." : null,
        detail: {
          invoice: invoiceHead(c.customer_id, c.cycle, total, issued, v.period),
          lines: [
            ...byDelivery.map((t) => ({ trip_id: t.trip_id, description: boardById.get(t.trip_id)?.trip_no ?? "", quantity: 1, unit_price: t.remaining, line_total: t.remaining })),
            ...extras.map(chargeLine),
          ],
          trips: Object.fromEntries([
            ...byDelivery.map((t) => [t.trip_id, lineTrip(t.trip_id, t.invoiced, [], t.revenue)] as const),
            ...chargeTrips.map((id) => [id, lineTrip(id, 0, [], Number(boardById.get(id)?.revenue_usd ?? 0))] as const),
          ]),
          payments: [],
          removedPayments: [],
        },
      };
    })
    .filter((r): r is Resolved => !!r);

  const sel = resolved.find((r) => r.d.key === selKey) ?? resolved[0] ?? null;
  const going = resolved.filter((r) => r.d.on);
  const blocked = going.find((r) => r.problem);
  const totals = new Map<string, number>();
  for (const r of going) totals.set(r.currency, cents((totals.get(r.currency) ?? 0) + r.amount));
  const totalText = [...totals.entries()].map(([c, v]) => m2(v, c)).join(" + ") || m2(0);

  function update(key: string, change: Partial<TripDraft> | Partial<PeriodDraft> | Partial<ChargesDraft>) {
    setDrafts((ds) => ds.map((d) => (d.key === key ? ({ ...d, ...change } as Draft) : d)));
  }

  // A trip's stages go in order: ticking a later one ticks the earlier ones,
  // and leaving one out leaves out the ones after it (raising a later stage
  // alone would bill the earlier ones with it).
  function toggle(r: Resolved) {
    const on = !r.d.on;
    setDrafts((ds) =>
      ds.map((d) => {
        if (d.key === r.d.key) return { ...d, on };
        if (r.d.kind === "trip" && d.kind === "trip" && d.tripId === r.d.tripId) {
          if (on && d.seq < r.d.seq) return { ...d, on: true };
          if (!on && d.seq > r.d.seq) return { ...d, on: false };
        }
        return d;
      }),
    );
  }

  async function raiseAll() {
    if (raising.current || !going.length || blocked) return;
    raising.current = true;
    setBusy(true);
    setNote(null);
    const ids: string[] = [];
    try {
      for (const r of going) {
        const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const chargeIds = r.detail.lines.map((l) => l.charge_id).filter((x): x is string => !!x);
        const res =
          r.d.kind === "trip"
            ? await post("/api/invoices/raise", { tripId: r.d.tripId, seq: r.d.seq, issuedOn: r.issued })
            : r.d.kind === "charges"
              ? await post("/api/invoices/charges", { tripId: r.d.tripId, chargeIds, issuedOn: r.issued })
              : await post("/api/invoices/period", {
                  customerId: r.d.customerId,
                  periodStart: r.d.start,
                  tripIds: r.detail.lines.map((l) => l.trip_id).filter((x): x is string => !!x),
                  chargeIds,
                  issuedOn: r.issued,
                });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          setNote(`${ids.length ? `Raised ${ids.length}, then stopped. ` : ""}${r.title} (${r.customer}): ${body.error || res.statusText}`);
          if (ids.length) {
            setDone((s) => new Set([...s, ...going.slice(0, ids.length).map((x) => x.d.key)]));
            await onRefresh();
          }
          return;
        }
        ids.push(body.id);
      }
      toast.success(ids.length === 1 ? "Invoice raised" : `${ids.length} invoices raised`);
      await onRaised(ids);
    } finally {
      raising.current = false;
      setBusy(false);
    }
  }

  // Extra charges to tick, for a charges draft or a period's.
  const chargeTicks = (list: TripCharge[], off: string[], toggle: (id: string, on: boolean) => void) => (
    <div className="bl-ptrips" role="group" aria-label="Extra charges on the invoice">
      {list.map((ch) => {
        const on = !off.includes(ch.id);
        const b = boardById.get(ch.trip_id);
        return (
          <label key={ch.id} className="bl-ptrip">
            <input type="checkbox" checked={on} disabled={busy} onChange={() => toggle(ch.id, !on)} />
            <span>
              <span>{CHARGE_LABEL[ch.kind]}{ch.description ? `: ${ch.description}` : ""}</span>
              <span className="rec-b">{[b?.trip_no, ch.place, ch.incurred_on ? dayLabel(ch.incurred_on) : null, ch.agreed_ref ? `OK: ${ch.agreed_ref}` : null].filter(Boolean).join(" · ")}</span>
            </span>
            <span className="rec-num">{m2(ch.amount, ch.currency)}</span>
          </label>
        );
      })}
    </div>
  );

  const chargesSide = (() => {
    if (!sel || sel.d.kind !== "charges") return null;
    const d = sel.d;
    return (
      <>
        <div className="field">
          <span className="bl-label">Extra charges, agreed with the customer</span>
          {chargeTicks(chargesFor(d), d.off, (id, on) => update(d.key, { off: on ? d.off.filter((x) => x !== id) : [...d.off, id] }))}
        </div>
        <div className="field">
          <label htmlFor="blIssuedX">Issue date</label>
          <input id="blIssuedX" type="date" max={todayIso} value={sel.issued} disabled={busy} onChange={(e) => update(d.key, { issuedOn: e.target.value })} />
          <div className="hint">Due {sel.issued ? dayLabel(sel.detail.invoice.due_on) : "—"}. An invoice of its own, for these charges only.</div>
        </div>
      </>
    );
  })();

  const periodSide = (() => {
    if (!sel || sel.d.kind !== "period") return null;
    const d = sel.d;
    const c = periodic.find((x) => x.customer_id === d.customerId)!;
    const v = periodView(c, d.start, d.off, todayIso);
    const line = (t: PeriodTrip, tickable: boolean) => {
      const b = boardById.get(t.trip_id);
      const on = tickable && !d.off.includes(t.trip_id);
      return (
        <label key={t.trip_id} className={"bl-ptrip" + (tickable ? "" : " off")}>
          <input
            type="checkbox"
            checked={on}
            disabled={!tickable || busy}
            onChange={() => update(d.key, { off: on ? [...d.off, t.trip_id] : d.off.filter((x) => x !== t.trip_id), issuedOn: null })}
          />
          <span>
            <span className="bl-mono">{b?.trip_no ?? "Trip"}</span>
            <span className="rec-b">
              {tickable ? `delivered ${dayLabel(t.delivered_on)}` : "waiting on its POD"}
              {b?.fleet_no || b?.horse_reg ? ` · ${b.fleet_no || b.horse_reg}` : ""}
            </span>
          </span>
          <span className="rec-num">{m2(t.remaining)}</span>
        </label>
      );
    };
    return (
      <>
        <div className="field">
          <label htmlFor="blPeriod">Invoice for</label>
          <select id="blPeriod" value={d.start} disabled={busy} onChange={(e) => update(d.key, { start: e.target.value, off: [], issuedOn: null })}>
            {v.starts.map((s) => {
              const p = periodOf(s, c.cycle);
              return <option key={s} value={s}>{periodLabel(p.start, p.end)}{s === v.current ? " (so far)" : ""}</option>;
            })}
          </select>
          {d.start === v.current ? <div className="hint">{v.label} isn&apos;t over: trips delivered later won&apos;t be on it.</div> : null}
        </div>
        <div className="bl-ptrips" role="group" aria-label="Trips on the invoice">
          {v.ready.map((t) => line(t, true))}
          {v.waiting.map((t) => line(t, false))}
          {!v.ready.length && !v.waiting.length ? <div className="hint">Nothing delivered up to {v.label} is left to invoice.</div> : null}
        </div>
        {v.later.length ? <div className="hint">{v.later.length} trip{v.later.length === 1 ? "" : "s"} delivered after {v.label} go on a later invoice.</div> : null}
        {periodCharges(c.customer_id).length ? (
          <div className="field">
            <span className="bl-label">Extra charges, agreed with the customer</span>
            {chargeTicks(periodCharges(c.customer_id), d.chargeOff, (id, on) => update(d.key, { chargeOff: on ? d.chargeOff.filter((x) => x !== id) : [...d.chargeOff, id] }))}
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="blIssued">Issue date</label>
          <input id="blIssued" type="date" max={todayIso} min={v.latestPod ?? undefined} value={sel.issued} disabled={busy} onChange={(e) => update(d.key, { issuedOn: e.target.value || null })} />
          <div className="hint">
            Due {sel.issued ? dayLabel(sel.detail.invoice.due_on) : "—"}.
            {v.latestPod && v.latestPod > v.period.end ? ` A POD came in on ${dayLabel(v.latestPod)}, so it can't be dated earlier.` : ""}
          </div>
        </div>
      </>
    );
  })();

  const tripSide = sel && sel.d.kind === "trip" ? (
    <div className="field">
      <label htmlFor="blIssuedT">Issue date</label>
      <input id="blIssuedT" type="date" max={todayIso} value={sel.issued} disabled={busy} onChange={(e) => update(sel.d.key, { issuedOn: e.target.value })} />
      <div className="hint">Due {sel.issued ? dayLabel(sel.detail.invoice.due_on) : "—"}. It can&apos;t be in the future, or before the stage it bills (loading, or the POD).</div>
    </div>
  ) : null;

  return (
    <BillDialog
      kicker="Billing · to invoice"
      title={resolved.length ? `Raise ${going.length} invoice${going.length === 1 ? "" : "s"} · ${totalText}` : "Nothing left to raise"}
      busy={busy}
      onClose={onClose}
      foot={
        <>
          <div className="bl-foot-note">
            {note ? <span className="bl-bad">{note}</span> : blocked ? <span className="bl-bad">{blocked.title}: {blocked.problem}</span> : resolved.length > 1 ? "Each gets the next number in your sequence, in this order." : "It gets the next number in your sequence."}
          </div>
          <div className="rec-btns">
            <button type="button" className="rec-btn" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="button" className="rec-btn main" disabled={busy || !going.length || !!blocked} onClick={raiseAll}>
              {busy ? "Raising…" : going.length ? `Raise ${going.length === 1 ? "invoice" : `${going.length} invoices`} · ${totalText}` : "Raise"}
            </button>
          </div>
        </>
      }
    >
      {resolved.length ? (
        <div className="bl-split">
          {resolved.length > 1 ? (
            <div className="bl-drafts" role="list" aria-label="Invoices to raise">
              {resolved.map((r) => (
                <div key={r.d.key} role="listitem" className={"bl-draft" + (r === sel ? " sel" : "") + (r.d.on ? "" : " out")}>
                  <input type="checkbox" checked={r.d.on} disabled={busy} onChange={() => toggle(r)} aria-label={`Raise ${r.title}, ${r.what}`} />
                  <button type="button" onClick={() => setSelKey(r.d.key)} aria-pressed={r === sel}>
                    <span className="bl-mono">{r.title}</span>
                    <span className="bl-draft-c">{r.customer}</span>
                    <span className="rec-b">{r.what}</span>
                    <span className="rec-num">{m2(r.amount, r.currency)}</span>
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <div className="bl-paper">
            {sel ? <InvoicePreview detail={sel.detail} lang={lang} /> : null}
          </div>
          <div className="bl-side">
            {sel ? (
              <>
                <div className="bl-side-h">
                  <div className="rec-a">{sel.customer}</div>
                  <div className="rec-b">{sel.title} · {sel.what}</div>
                </div>
                {periodSide ?? chargesSide ?? tripSide}
              </>
            ) : null}
            <div className="field">
              <span className="bl-label">Preview in</span>
              <div className="rec-filters">
                <button type="button" className={"chip" + (lang === "en" ? " on" : "")} aria-pressed={lang === "en"} onClick={() => setLang("en")}>English</button>
                <button type="button" className={"chip" + (lang === "fr" ? " on" : "")} aria-pressed={lang === "fr"} onClick={() => setLang("fr")}>Français</button>
              </div>
              <div className="hint">Only the preview: you choose the language again when you print.</div>
            </div>
          </div>
        </div>
      ) : (
        <div className="bl-none">Nothing here is left to raise: it may have been invoiced already. Close this to see the list as it is now.</div>
      )}
    </BillDialog>
  );
}

// ---------------------------------------------------------------------------
// The customer's OK for a trip's extra charges (PATCH /api/trip-charges/[id]
// with agreed: true), from Billing -> To invoice. Changing a charge stays on
// the trip's Cost docket.

export function AgreeDialog({
  tripId,
  data,
  onClose,
  onChanged,
}: {
  tripId: string;
  data: BootstrapPayload;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const b = data.board.find((x) => x.trip_id === tripId);
  const pending = data.charges.filter((ch) => ch.trip_id === tripId && !ch.agreed_at && !ch.invoice_id);
  const [off, setOff] = useState<string[]>([]);
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const ticked = pending.filter((ch) => !off.includes(ch.id));
  const totals = new Map<string, number>();
  for (const ch of ticked) totals.set(ch.currency, cents((totals.get(ch.currency) ?? 0) + Number(ch.amount)));
  const totalText = [...totals.entries()].map(([c, v]) => m2(v, c)).join(" + ");

  async function agree() {
    if (!ticked.length) return;
    setBusy(true);
    setNote(null);
    try {
      for (const ch of ticked) {
        const res = await fetch(`/api/trip-charges/${ch.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agreed: true, agreedRef: ref }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setNote(`${CHARGE_LABEL[ch.kind]}: ${body.error || res.statusText}`);
          await onChanged();
          return;
        }
      }
      toast.success(ticked.length === 1 ? "Marked agreed: ready to invoice" : `${ticked.length} marked agreed: ready to invoice`);
      await onChanged();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <BillDialog
      kicker={`Extra charges · ${b?.trip_no ?? ""}`}
      title={`${b?.customer ?? "The customer"} agreed`}
      sub={b ? `${b.origin} → ${b.destination}` : undefined}
      busy={busy}
      onClose={onClose}
      foot={
        <>
          <div className="bl-foot-note">{note ? <span className="bl-bad">{note}</span> : "Once agreed, they're ready to invoice under To invoice."}</div>
          <div className="rec-btns">
            <button type="button" className="rec-btn" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="button" className="rec-btn main" disabled={busy || !ticked.length} onClick={agree}>
              {busy ? "Saving…" : ticked.length ? `Mark ${ticked.length} agreed · ${totalText}` : "Tick what they agreed"}
            </button>
          </div>
        </>
      }
    >
      {pending.length ? (
        <div className="bl-agree">
          <div className="bl-ptrips" role="group" aria-label="Extra charges they agreed">
            {pending.map((ch) => {
              const on = !off.includes(ch.id);
              return (
                <label key={ch.id} className="bl-ptrip">
                  <input type="checkbox" checked={on} disabled={busy} onChange={() => setOff((o) => (on ? [...o, ch.id] : o.filter((x) => x !== ch.id)))} />
                  <span>
                    <span>{CHARGE_LABEL[ch.kind]}{ch.description ? `: ${ch.description}` : ""}</span>
                    <span className="rec-b">
                      {[Number(ch.quantity) !== 1 ? `${Number(ch.quantity)} × ${m2(ch.unit_price, ch.currency)}` : null, ch.place, ch.incurred_on ? dayLabel(ch.incurred_on) : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="rec-num">{m2(ch.amount, ch.currency)}</span>
                </label>
              );
            })}
          </div>
          <div className="field">
            <label htmlFor="blAgreeRef">Their OK (optional reference)</label>
            <input id="blAgreeRef" type="text" placeholder="e.g. email from their logistics manager, 18 Dec; or PO 4471" value={ref} onChange={(e) => setRef(e.target.value)} />
            <div className="hint">Kept with each charge, so you can show it if the invoice is questioned.</div>
          </div>
          <Link className="bl-linkbtn" href={`/docket?trip=${tripId}&tab=charges`}>Change a charge on the trip&apos;s Cost docket</Link>
        </div>
      ) : (
        <div className="bl-none">Nothing on this trip is waiting for the customer&apos;s OK.</div>
      )}
    </BillDialog>
  );
}
