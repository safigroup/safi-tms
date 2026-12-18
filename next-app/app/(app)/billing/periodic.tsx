"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { dayIn, m0, m2, rigLine, today } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import {
  CYCLE_LABEL,
  defaultIssueDate,
  defaultPeriod,
  periodLabel,
  periodOf,
  type PeriodCustomer,
  type PeriodTrip,
} from "@/lib/billing/periodic";
import type { BoardTrip } from "@/lib/types";

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// One row of Billing -> By period's list: a customer billed monthly or
// bi-weekly with delivered trips still to invoice.
export function PeriodRow({ c, selected, onSelect }: { c: PeriodCustomer; selected: boolean; onSelect: () => void }) {
  const current = c.current.reduce((s, t) => s + t.remaining, 0);
  const now = c.cycle === "monthly" ? "this month" : "this period";
  const parts = [
    c.due.length ? `${c.due.length} ready` : null,
    c.waiting.length ? `${c.waiting.length} waiting for POD` : null,
    c.current.length ? `${c.current.length} delivered ${now}` : null,
  ].filter(Boolean);
  return (
    <li className={"tap" + (selected ? " sel" : "")} onClick={onSelect}>
      <div>
        <div className="r-no">{CYCLE_LABEL[c.cycle]}</div>
        <div className="r-title">{c.customer}</div>
        <div className="r-sub">{parts.join(" · ")}</div>
        <div className="r-tags">
          {c.duePeriod ? <span className="pill violet">{periodLabel(c.duePeriod.start, c.duePeriod.end)} invoice due</span> : null}
          {c.waiting.length ? <span className="pill warn">waiting on POD</span> : null}
        </div>
      </div>
      <div className="r-right">
        {c.dueAmount > 0 ? (
          <>
            <div className="r-amt">{m0(c.dueAmount)}</div>
            {current > 0 ? <div className="r-min">+ {m0(current)} {now}</div> : null}
          </>
        ) : current > 0 ? (
          <>
            <div className="r-amt">{m0(current)}</div>
            <div className="r-min">{now} so far</div>
          </>
        ) : (
          <>
            <div className="r-amt">{m0(c.waitingAmount)}</div>
            <div className="r-min">held by POD</div>
          </>
        )}
      </div>
    </li>
  );
}

// Billing -> By period's detail: one customer's period (a month, or half of
// one), its trips ticked, and the button that raises the invoice
// (POST /api/invoices/period).
export function PeriodInvoicePanel({
  c,
  board,
  paymentDays,
  canWrite,
  onRaised,
}: {
  c: PeriodCustomer;
  board: BoardTrip[];
  paymentDays: number;
  canWrite: boolean;
  onRaised: (invoiceId: string) => Promise<void>;
}) {
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const current = periodOf(todayIso, c.cycle).start;
  // The period shown, by its first day.
  const [start, setStart] = useState(() => defaultPeriod(c, todayIso).start);
  // Ticked by default; this holds the ones unticked, for the period shown.
  const [off, setOff] = useState<Set<string>>(new Set());
  // null: follow the suggested date as the ticks change.
  const [issuedOn, setIssuedOn] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const raising = useRef(false);

  const byId = useMemo(() => new Map(board.map((b) => [b.trip_id, b])), [board]);
  const period = periodOf(start, c.cycle);
  const label = periodLabel(period.start, period.end);
  const earlier = c.cycle === "monthly" ? "months" : "periods";
  // "in November 2026", "1–15 Dec 2026".
  const when = c.cycle === "monthly" ? `in ${label}` : label;
  const startOf = (t: PeriodTrip) => periodOf(t.delivered_on, c.cycle).start;
  const starts = [...new Set([start, ...c.trips.map(startOf)])].sort().reverse();

  const upTo = c.trips.filter((t) => t.delivered_on <= period.end);
  const ready = upTo.filter((t) => t.pod_in_hand);
  const inPeriod = ready.filter((t) => t.delivered_on >= period.start);
  const carried = ready.filter((t) => t.delivered_on < period.start);
  const waiting = upTo.filter((t) => !t.pod_in_hand);
  const later = c.trips.filter((t) => t.delivered_on > period.end);
  const ticked = ready.filter((t) => !off.has(t.trip_id));
  const total = Math.round(ticked.reduce((s, t) => s + t.remaining, 0) * 100) / 100;
  const suggested = defaultIssueDate(period.end, ticked.map((t) => t.pod_on), todayIso);
  const issued = issuedOn ?? suggested;
  const latestPod = ticked.reduce<string | null>((d, t) => (t.pod_on && (!d || t.pod_on > d) ? t.pod_on : d), null);

  function pick(s: string) {
    setStart(s);
    setOff(new Set());
    setIssuedOn(null);
    setNote(null);
  }

  function toggle(id: string) {
    setOff((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function raise() {
    if (raising.current || !ticked.length) return;
    if (!issued) return setNote("Pick the invoice's issue date.");
    raising.current = true;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/invoices/period", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: c.customer_id, periodStart: period.start, tripIds: ticked.map((t) => t.trip_id), issuedOn: issued }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return setNote(body.error || res.statusText);
      toast.success(`${label} invoice raised`);
      await onRaised(body.id);
    } finally {
      raising.current = false;
      setBusy(false);
    }
  }

  const line = (t: PeriodTrip, tickable: boolean) => {
    const b = byId.get(t.trip_id);
    const on = tickable && !off.has(t.trip_id);
    const what = [
      `delivered ${dayLabel(t.delivered_on)}`,
      b ? rigLine(b) || null : null,
      t.invoiced > 0 ? `${m2(t.invoiced)} invoiced before, of ${m2(t.revenue)}` : null,
    ].filter(Boolean).join(" · ");
    return (
      <li key={t.trip_id} className={"recall-line" + (on ? " on" : "")}>
        {tickable ? (
          <label className="recall-head">
            <input type="checkbox" checked={on} disabled={!canWrite} onChange={() => toggle(t.trip_id)} />
            <span><b>{b?.trip_no ?? "Trip"}</b>{b ? `${b.origin} → ${b.destination}` : ""}</span>
            <span className="month-amt">{m2(t.remaining)}</span>
          </label>
        ) : (
          <div className="recall-head">
            <span className="pill warn">no POD</span>
            <span><b>{b?.trip_no ?? "Trip"}</b>{b ? `${b.origin} → ${b.destination}` : ""}</span>
            <span className="month-amt">{m2(t.remaining)}</span>
          </div>
        )}
        <div className="recall-was">{what}</div>
      </li>
    );
  };

  return (
    <>
      <div className="d-head trip-card">
        <div className="r-no">Billed {c.cycle === "monthly" ? "monthly" : "bi-weekly"}</div>
        <div className="tc-title">{c.customer}</div>
        <div className="d-figs">
          <div><div className="k">Ticked</div><div className="v">{m2(total)}</div></div>
          <div><div className="k">Trips</div><div className="v">{ticked.length} of {ready.length}</div></div>
          <div><div className="k">Waiting for POD</div><div className={"v" + (waiting.length ? " warn" : "")}>{waiting.length}</div></div>
        </div>
      </div>
      <div className="d-sec">
        <div className="field">
          <label htmlFor="mMonth">Invoice for</label>
          <select id="mMonth" value={start} onChange={(e) => pick(e.target.value)}>
            {starts.map((s) => {
              const p = periodOf(s, c.cycle);
              return <option key={s} value={s}>{periodLabel(p.start, p.end)}{s === current ? " (so far)" : ""}</option>;
            })}
          </select>
          <div className="hint">
            Trips delivered {when} with their POD in hand, and any from earlier {earlier} still to invoice.
            {start === current ? ` ${label} isn't over: trips delivered later won't be on it.` : ""}
          </div>
        </div>
      </div>
      {ready.length || waiting.length ? (
        <ul className="recall-lines">
          {inPeriod.length ? <li className="recall-leg">Delivered {when}</li> : null}
          {inPeriod.map((t) => line(t, true))}
          {carried.length ? <li className="recall-leg">From earlier {earlier}</li> : null}
          {carried.map((t) => line(t, true))}
          {waiting.length ? <li className="recall-leg">Waiting for the POD: goes on a later invoice once it&apos;s in</li> : null}
          {waiting.map((t) => line(t, false))}
        </ul>
      ) : (
        <div className="d-sec"><div className="d-hint">Nothing delivered up to {label} is left to invoice.</div></div>
      )}
      {later.length ? (
        <div className="d-sec"><div className="d-hint">{later.length} trip{later.length === 1 ? "" : "s"} delivered after {label} go{later.length === 1 ? "es" : ""} on a later invoice.</div></div>
      ) : null}
      <div className="d-sec">
        {note ? <div className="note bad">{note}</div> : null}
        {canWrite ? (
          <>
            <div className="field">
              <label htmlFor="mIssued">Issue date</label>
              <input id="mIssued" type="date" max={todayIso} min={latestPod ?? undefined} value={issued} onChange={(e) => setIssuedOn(e.target.value)} />
              <div className="hint">
                Due {issued ? dayLabel(addDays(issued, paymentDays)) : "—"} ({paymentDays ? `${paymentDays} days to pay` : "on presentation"}).
                {latestPod && latestPod > period.end ? ` A POD came in on ${dayLabel(latestPod)}, so it can't be dated earlier.` : ""}
              </div>
            </div>
            <button className="primary" disabled={busy || !ticked.length} onClick={raise}>
              {busy ? "Raising…" : ticked.length ? `Raise ${label} invoice · ${m2(total)}` : "Tick the trips to invoice"}
            </button>
          </>
        ) : (
          <div className="d-hint">You have read-only access to billing.</div>
        )}
      </div>
    </>
  );
}

// The trips on an invoice that has several (a period's), in its detail.
export function InvoiceTrips({
  lines,
  trips,
  currency,
}: {
  lines: { trip_id: string | null; line_total: number }[];
  trips: Record<string, {
    trip_no: string;
    origin: string;
    destination: string;
    actual_delivery_at: string | null;
    invoiced_before: number;
    horse_reg: string | null;
    fleet_no: string | null;
    trailer_reg: string | null;
    driver: string | null;
  }>;
  currency: string;
}) {
  const timeZone = useCompanyTimeZone();
  return (
    <ul className="list" style={{ maxHeight: 260 }}>
      {lines.map((l, i) => {
        const t = l.trip_id ? trips[l.trip_id] : undefined;
        return (
          <li key={l.trip_id ?? i}>
            <div>
              <div className="r-no">{t?.trip_no ?? "—"}</div>
              <div className="r-mono">
                {t ? `${t.origin} → ${t.destination}` : ""}
                {t?.actual_delivery_at ? ` · delivered ${dayLabel(dayIn(timeZone)(t.actual_delivery_at))}` : ""}
              </div>
              {t && rigLine(t) ? <div className="r-sub">{rigLine(t)}</div> : null}
            </div>
            <div className="r-right">
              <div className="r-amt">{m2(l.line_total, currency)}</div>
              {t && t.invoiced_before > 0 ? <div className="r-min">balance after {m2(t.invoiced_before, currency)}</div> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
