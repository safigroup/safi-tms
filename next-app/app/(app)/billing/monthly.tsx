"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { dayIn, m0, m2, today } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import { monthName } from "@/lib/trucks/salaries";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { defaultIssueDate, defaultMonth, monthEnd, monthOf, monthStart, type MonthlyCustomer, type MonthlyTrip } from "@/lib/billing/monthly";
import type { BoardTrip } from "@/lib/types";

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// One row of Billing -> Monthly's list: a monthly-billed customer with
// delivered trips still to invoice.
export function MonthlyRow({ c, selected, onSelect }: { c: MonthlyCustomer; selected: boolean; onSelect: () => void }) {
  const thisMonth = c.thisMonth.reduce((s, t) => s + t.remaining, 0);
  const parts = [
    c.due.length ? `${c.due.length} ready` : null,
    c.waiting.length ? `${c.waiting.length} waiting for POD` : null,
    c.thisMonth.length ? `${c.thisMonth.length} delivered this month` : null,
  ].filter(Boolean);
  return (
    <li className={"tap" + (selected ? " sel" : "")} onClick={onSelect}>
      <div>
        <div className="r-no">Monthly</div>
        <div className="r-title">{c.customer}</div>
        <div className="r-sub">{parts.join(" · ")}</div>
        <div className="r-tags">
          {c.dueMonth ? <span className="pill violet">{monthName(c.dueMonth)} invoice due</span> : null}
          {c.waiting.length ? <span className="pill warn">waiting on POD</span> : null}
        </div>
      </div>
      <div className="r-right">
        {c.dueAmount > 0 ? (
          <>
            <div className="r-amt">{m0(c.dueAmount)}</div>
            {thisMonth > 0 ? <div className="r-min">+ {m0(thisMonth)} this month</div> : null}
          </>
        ) : thisMonth > 0 ? (
          <>
            <div className="r-amt">{m0(thisMonth)}</div>
            <div className="r-min">this month so far</div>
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

// Billing -> Monthly's detail: one customer's month, its trips ticked, and
// the button that raises the invoice (POST /api/invoices/monthly).
export function MonthlyInvoicePanel({
  c,
  board,
  paymentDays,
  canWrite,
  onRaised,
}: {
  c: MonthlyCustomer;
  board: BoardTrip[];
  paymentDays: number;
  canWrite: boolean;
  onRaised: (invoiceId: string) => Promise<void>;
}) {
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const thisMonth = monthOf(todayIso);
  const [month, setMonth] = useState(() => defaultMonth(c, todayIso));
  // Ticked by default; this holds the ones unticked, for the month shown.
  const [off, setOff] = useState<Set<string>>(new Set());
  // null: follow the suggested date as the ticks change.
  const [issuedOn, setIssuedOn] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const raising = useRef(false);

  const byId = useMemo(() => new Map(board.map((b) => [b.trip_id, b])), [board]);
  const months = [...new Set([month, ...c.trips.map((t) => monthOf(t.delivered_on))])].sort().reverse();

  const upTo = c.trips.filter((t) => monthOf(t.delivered_on) <= month);
  const ready = upTo.filter((t) => t.pod_in_hand);
  const inMonth = ready.filter((t) => monthOf(t.delivered_on) === month);
  const carried = ready.filter((t) => monthOf(t.delivered_on) < month);
  const waiting = upTo.filter((t) => !t.pod_in_hand);
  const later = c.trips.filter((t) => monthOf(t.delivered_on) > month);
  const ticked = ready.filter((t) => !off.has(t.trip_id));
  const total = Math.round(ticked.reduce((s, t) => s + t.remaining, 0) * 100) / 100;
  const suggested = defaultIssueDate(month, ticked.map((t) => t.pod_on), todayIso);
  const issued = issuedOn ?? suggested;
  const latestPod = ticked.reduce<string | null>((d, t) => (t.pod_on && (!d || t.pod_on > d) ? t.pod_on : d), null);

  function pickMonth(m: string) {
    setMonth(m);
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
      const res = await fetch("/api/invoices/monthly", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: c.customer_id, month: monthStart(month), tripIds: ticked.map((t) => t.trip_id), issuedOn: issued }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return setNote(body.error || res.statusText);
      toast.success(`${monthName(month)} invoice raised`);
      await onRaised(body.id);
    } finally {
      raising.current = false;
      setBusy(false);
    }
  }

  const line = (t: MonthlyTrip, tickable: boolean) => {
    const b = byId.get(t.trip_id);
    const on = tickable && !off.has(t.trip_id);
    const what = [
      `delivered ${dayLabel(t.delivered_on)}`,
      b?.fleet_no ? b.fleet_no + (b.trailer_reg ? ` · ${b.trailer_reg}` : "") : null,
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
        <div className="r-no">Billed monthly</div>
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
          <select id="mMonth" value={month} onChange={(e) => pickMonth(e.target.value)}>
            {months.map((m) => <option key={m} value={m}>{monthName(m)}{m === thisMonth ? " (so far)" : ""}</option>)}
          </select>
          <div className="hint">
            Trips delivered in {monthName(month)} with their POD in hand, and any from earlier months still to invoice.
            {month === thisMonth ? ` ${monthName(month)} isn't over: trips delivered later this month won't be on it.` : ""}
          </div>
        </div>
      </div>
      {ready.length || waiting.length ? (
        <ul className="recall-lines">
          {inMonth.length ? <li className="recall-leg">Delivered in {monthName(month)}</li> : null}
          {inMonth.map((t) => line(t, true))}
          {carried.length ? <li className="recall-leg">From earlier months</li> : null}
          {carried.map((t) => line(t, true))}
          {waiting.length ? <li className="recall-leg">Waiting for the POD: goes on a later invoice once it&apos;s in</li> : null}
          {waiting.map((t) => line(t, false))}
        </ul>
      ) : (
        <div className="d-sec"><div className="d-hint">Nothing delivered up to {monthName(month)} is left to invoice.</div></div>
      )}
      {later.length ? (
        <div className="d-sec"><div className="d-hint">{later.length} trip{later.length === 1 ? "" : "s"} delivered after {monthName(month)} go{later.length === 1 ? "es" : ""} on a later invoice.</div></div>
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
                {latestPod && latestPod > monthEnd(month) ? ` A POD came in on ${dayLabel(latestPod)}, so it can't be dated earlier.` : ""}
              </div>
            </div>
            <button className="primary" disabled={busy || !ticked.length} onClick={raise}>
              {busy ? "Raising…" : ticked.length ? `Raise ${monthName(month)} invoice · ${m2(total)}` : "Tick the trips to invoice"}
            </button>
          </>
        ) : (
          <div className="d-hint">You have read-only access to billing.</div>
        )}
      </div>
    </>
  );
}

// The trips on an invoice that has several (a monthly one), in its detail.
export function InvoiceTrips({
  lines,
  trips,
  currency,
}: {
  lines: { trip_id: string | null; line_total: number }[];
  trips: Record<string, { trip_no: string; origin: string; destination: string; actual_delivery_at: string | null; invoiced_before: number }>;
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
