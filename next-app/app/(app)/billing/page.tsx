"use client";

import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { dayIn, m0, m2, lab, rigLine, today, truckName } from "@/lib/format";
import { splitLines } from "@/lib/company";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { PageLoading } from "@/lib/components/Loading";
import { PageBand } from "@/lib/components/PageBand";
import { countryName, printDate, t, invoiceTypeLabel, type PrintLang } from "@/lib/print/translations";
import type { ArInvoice, BillableTrip, BoardTrip } from "@/lib/types";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { CashAccountField, useCashAccountChoice } from "@/lib/components/CashAccountField";
import { cycleOf, isPeriodic, periodicByCustomer, periodicNoun, periodLabel, withAdvance } from "@/lib/billing/periodic";
import { InvoiceTrips, PeriodInvoicePanel, PeriodRow } from "./periodic";

// Mirrors lib/auth/permissions.ts's CAN_MANAGE_BILLING -- UI convenience
// only (hides actions a role can't use), the route handlers are the real check.
const CAN_MANAGE_BILLING = ["owner", "admin", "finance"];

const BUCKETS: [string, string, (i: ArInvoice) => boolean][] = [
  ["open", "Unpaid", (i) => Number(i.outstanding) > 0],
  ["current", "Current", (i) => i.bucket === "current"],
  ["b1", "1–30", (i) => i.bucket === "1-30"],
  ["b2", "31–60", (i) => i.bucket === "31-60"],
  ["b3", "60+", (i) => i.bucket === "60+"],
  ["settled", "Settled", (i) => i.bucket === "settled"],
  ["cancelled", "Cancelled", (i) => i.bucket === "cancelled"],
  ["all", "All", () => true],
];

// A line's trip (an invoice for several trips prints them as a table).
type LineTrip = {
  trip_id: string;
  trip_no: string;
  origin: string;
  destination: string;
  fleet_no: string | null;
  horse_reg: string | null;
  // the trailer that went on the trip (recorded when it started loading)
  trailer_reg: string | null;
  driver: string | null;
  commodity: string | null;
  container_no: string | null;
  actual_load_date: string | null;
  actual_delivery_at: string | null;
  revenue_usd: number;
  invoiced_before: number;
  // every stage invoiced for the trip (per-trip invoices only)
  account: TripStage[];
};

type TripStage = {
  invoice_id: string;
  invoice_no: string;
  stage: string;
  issued_on: string;
  status: string;
  amount: number;
  received: number;
  last_paid_on: string | null;
  this_invoice: boolean;
};

type InvoiceDetail = {
  invoice: {
    id: string;
    invoice_no: string;
    invoice_type: string;
    currency: string;
    subtotal: number;
    total_due: number;
    issued_on: string;
    due_on: string;
    // A period invoice's first and last days (a month, or half of one); null otherwise.
    period_start: string | null;
    period_end: string | null;
    customers: { name: string; country: string | null; tpin: string | null; contact_email: string | null; payment_terms: string | null } | null;
  };
  lines: { trip_id: string | null; description: string; quantity: number; unit_price: number; line_total: number }[];
  trips: Record<string, LineTrip>;
  payments: { id: string; amount: number; currency: string; received_on: string; method: string | null; reference: string | null; cash_account_id: string | null }[];
  removedPayments: { payment: string | null; reason: string | null; by: string; at: string }[];
};

export default function BillingPage() {
  const searchParams = useSearchParams();
  // The company's data, shared with every page (lib/components/Bootstrap.tsx);
  // load() looks again, after a save.
  const boot = useBootstrap();
  const { data } = boot;
  const loadError = bootstrapProblem(boot);
  const load = async () => { await boot.refresh(); };
  const [tab, setTab] = useState<"bill" | "month" | "inv">("bill");
  const timeZone = useCompanyTimeZone();
  const [bucket, setBucket] = useState("open");
  const [selected, setSelected] = useState<string | null>(null);
  const [printData, setPrintData] = useState<InvoiceDetail | null>(null);
  const [printLang, setPrintLang] = useState<PrintLang>("en");

  // A link to one trip (?trip=) opens it ready to invoice, once.
  const linkedTrip = useRef(false);
  useEffect(() => {
    if (!data || linkedTrip.current) return;
    linkedTrip.current = true;
    const wanted = searchParams.get("trip");
    const customer = searchParams.get("customer");
    if (wanted && data.billable.some((t) => t.trip_id === wanted)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- opening the linked trip once its data is in
      setTab("bill");
      setSelected(wanted);
    } else if (customer && data.periodic.some((t) => t.customer_id === customer)) {
      // A link to a customer billed by period (?customer=, from the Overview) opens their period.
      setTab("month");
      setSelected(customer);
    }
  }, [data, searchParams]);


  useEffect(() => {
    if (printData) window.print();
  }, [printData]);

  if (!data) return <PageLoading kicker="Billing" figs={4} />;

  const out = data.ar.filter((i) => Number(i.outstanding) > 0);
  const overdue = out.filter((i) => i.days_overdue > 0);
  const totalOut = out.reduce((s, i) => s + Number(i.outstanding), 0);
  const totalOver = overdue.reduce((s, i) => s + Number(i.outstanding), 0);
  const raisable = data.billable.reduce(
    (s, t) => s + t.milestones_due.filter((m) => m.raisable).reduce((s2, m) => s2 + m.amount_usd, 0),
    0,
  );
  const blocked = data.billable.filter((t) => t.milestones_due.length > 0 && !t.milestones_due.some((m) => m.raisable));
  const blockedVal = blocked.reduce((s, t) => s + t.milestones_due.reduce((s2, m) => s2 + m.amount_usd, 0), 0);

  // Customers billed by period (monthly or bi-weekly): a period's invoice is
  // due once the period is over (lib/billing/periodic.ts). The tab shows
  // once any customer is billed by period.
  const periodic = periodicByCustomer(data.periodic, today(timeZone));
  const periodDue = periodic.filter((c) => c.duePeriod);
  const periodDueVal = periodic.reduce((s, c) => s + c.dueAmount, 0);
  const periodDueTrips = periodic.reduce((s, c) => s + c.due.length, 0);
  const periodWaiting = periodic.reduce((s, c) => s + c.waiting.length, 0);
  const periodWaitingVal = periodic.reduce((s, c) => s + c.waitingAmount, 0);
  const showPeriodic = periodic.length > 0 || data.customers.some((c) => isPeriodic(c.billing));
  const readyVal = raisable + periodDueVal;
  const readyTrips = data.billable.length + periodDueTrips;
  const podCount = blocked.length + periodWaiting;

  // What went on each trip (truck, trailer, driver), for the lists' rows.
  const boardById = new Map(data.board.map((b) => [b.trip_id, b]));
  const boardByNo = new Map(data.board.map((b) => [b.trip_no, b]));
  const invoiceRig = (i: ArInvoice) => {
    const onIt = (i.trips ?? "").split(", ").map((no) => boardByNo.get(no)).filter((b): b is BoardTrip => !!b);
    if (onIt.length === 1) return rigLine(onIt[0]);
    // An invoice for several trips: the trucks that ran them.
    const trucks = [...new Set(onIt.map((b) => b.fleet_no || b.horse_reg).filter(Boolean))];
    return trucks.length ? `Trucks ${trucks.slice(0, 4).join(", ")}${trucks.length > 4 ? ` +${trucks.length - 4}` : ""}` : "";
  };

  const bucketFn = BUCKETS.find((b) => b[0] === bucket)![2];
  const invRows = data.ar.filter(bucketFn);
  const canWrite = CAN_MANAGE_BILLING.includes(data.role);

  async function printInvoice(id: string, lang: PrintLang) {
    const res = await fetch(`/api/invoices/${id}`);
    if (!res.ok) return;
    const body: InvoiceDetail = await res.json();
    setPrintData(body);
    setPrintLang(lang);
  }

  return (
    <>
      {loadError ? <div className="note bad">{loadError}</div> : null}
      <PageBand
        kicker="Billing"
        title={readyVal > 0 ? `${m0(readyVal)} ready to invoice` : out.length ? `${out.length} unpaid invoice${out.length === 1 ? "" : "s"}` : "All caught up"}
        sub={`${data.billable.length} trip${data.billable.length === 1 ? "" : "s"} to bill${periodDue.length ? ` · ${periodDue.length} ${periodicNoun(periodDue.map((c) => c.cycle), periodDue.length)} due` : ""} · ${out.length} invoice${out.length === 1 ? "" : "s"} unpaid${overdue.length ? `, ${overdue.length} overdue` : ""}`}
        figs={[
          { key: "raise", k: "Ready to raise", v: m0(readyVal), tone: readyVal > 0 ? "pos" : undefined, n: `${readyTrips} trip${readyTrips === 1 ? "" : "s"}` },
          { key: "pod", k: "Blocked on POD", v: m0(blockedVal + periodWaitingVal), tone: podCount ? "warn" : undefined, n: `${podCount} delivered, no POD` },
          { key: "out", k: "Outstanding", v: m0(totalOut), n: `${out.length} unpaid` },
          { key: "over", k: "Overdue", v: m0(totalOver), tone: overdue.length ? "bad" : undefined, n: overdue.length ? overdue.length + " past due" : "nothing past due" },
        ]}
      />
      <div className="grid">
        <div className="panel">
          <div className="tabs">
            <button className={tab === "bill" ? "on" : ""} onClick={() => { setTab("bill"); setSelected(null); }}>
              Ready to bill {data.billable.length ? <span className="c">{data.billable.length}</span> : null}
            </button>
            {showPeriodic ? (
              <button className={tab === "month" ? "on" : ""} onClick={() => { setTab("month"); setSelected(null); }}>
                By period {periodDue.length ? <span className="c">{periodDue.length}</span> : null}
              </button>
            ) : null}
            <button className={tab === "inv" ? "on" : ""} onClick={() => { setTab("inv"); setSelected(null); }}>
              Receivables {out.length ? <span className="c">{out.length}</span> : null}
            </button>
          </div>
          {tab === "inv" ? (
            <div className="chips">
              {BUCKETS.map(([key, label, fn]) => (
                <button key={key} className={"chip" + (bucket === key ? " on" : "")} onClick={() => setBucket(key)}>
                  {label}<span className="c">{data.ar.filter(fn).length}</span>
                </button>
              ))}
            </div>
          ) : null}
          <ul className="list">
            {tab === "bill" ? (
              data.billable.length ? data.billable.map((t) => {
                const raisableNow = t.milestones_due.filter((m) => m.raisable);
                const tags = raisableNow.length
                  ? raisableNow.map((m) => <span key={m.seq} className="pill violet">{m.label.toLowerCase()} due</span>)
                  : [<span key="w" className="pill warn">waiting on POD</span>];
                const nextAmount = (raisableNow[0] ?? t.milestones_due[0])?.amount_usd ?? 0;
                const b = boardById.get(t.trip_id);
                const rig = b ? rigLine(b) : "";
                return (
                  <li key={t.trip_id} className={"tap" + (selected === t.trip_id ? " sel" : "")} onClick={() => setSelected(t.trip_id)}>
                    <div>
                      <div className="r-no">{t.trip_no}</div>
                      <div className="r-title">{t.customer}</div>
                      <div className="r-sub">{t.route}</div>
                      {rig ? <div className="r-sub">{rig}</div> : null}
                      <div className="r-tags">{tags}</div>
                    </div>
                    <div className="r-right">
                      <div className="r-amt">{m0(t.revenue_usd)}</div>
                      <div className="r-min">next {m0(nextAmount)}</div>
                    </div>
                  </li>
                );
              }) : <li className="empty">Nothing waiting to be billed.</li>
            ) : tab === "month" ? (
              periodic.length ? periodic.map((c) => (
                <PeriodRow key={c.customer_id} c={c} selected={selected === c.customer_id} onSelect={() => setSelected(c.customer_id)} />
              )) : <li className="empty">No customer billed monthly or bi-weekly has delivered trips left to invoice.</li>
            ) : (
              invRows.length ? invRows.map((i) => {
                const st = Number(i.outstanding) <= 0 ? "good" : i.days_overdue > 0 ? "bad" : "violet";
                const rig = invoiceRig(i);
                return (
                  <li key={i.id} className={"tap" + (selected === i.id ? " sel" : "")} onClick={() => setSelected(i.id)}>
                    <div>
                      <div className="r-no">
                        {i.invoice_no} · {i.period_start && i.period_end ? `${periodLabel(i.period_start, i.period_end)} · ${i.trip_count} trip${i.trip_count === 1 ? "" : "s"}` : i.trips || ""}
                      </div>
                      <div className="r-title">{i.customer}</div>
                      <div className="r-sub">{lab(i.invoice_type)} · issued {i.issued_on}</div>
                      {rig ? <div className="r-sub">{rig}</div> : null}
                      <div className="r-tags">
                        <span className={"pill " + st}>{Number(i.outstanding) <= 0 ? "settled" : lab(i.status)}</span>
                        {i.days_overdue > 0 ? <span className="pill bad">{i.days_overdue}d overdue</span> : null}
                      </div>
                    </div>
                    <div className="r-right">
                      <div className="r-amt">{m0(i.outstanding, i.currency)}</div>
                      <div className="r-min">of {m0(i.total_due, i.currency)}</div>
                    </div>
                  </li>
                );
              }) : <li className="empty">Nothing here.</li>
            )}
          </ul>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Detail</h2></div>
          {tab === "bill" && selected ? (
            <RaiseInvoicePanel
              key={selected}
              trip={data.billable.find((t) => t.trip_id === selected)!}
              rig={(() => {
                const b = boardById.get(selected);
                return b ? rigLine(b) : "";
              })()}
              balanceBy={(() => {
                const billing = data.customers.find((c) => c.id === data.billable.find((t) => t.trip_id === selected)?.customer_id)?.billing;
                return withAdvance(billing) ? cycleOf(billing) : null;
              })()}
              onRaised={async (invoiceId) => {
                await load();
                setTab("inv");
                setSelected(invoiceId);
              }}
              canWrite={canWrite}
            />
          ) : tab === "month" && selected && periodic.some((c) => c.customer_id === selected) ? (
            <PeriodInvoicePanel
              key={selected}
              c={periodic.find((c) => c.customer_id === selected)!}
              board={data.board}
              paymentDays={Number(data.customers.find((c) => c.id === selected)?.payment_days ?? 0)}
              canWrite={canWrite}
              onRaised={async (invoiceId) => {
                await load();
                setTab("inv");
                setSelected(invoiceId);
              }}
            />
          ) : tab === "inv" && selected ? (
            <InvoiceDetailPanel
              key={selected}
              invoiceId={selected}
              ar={data.ar}
              onChanged={load}
              onPrint={(lang) => printInvoice(selected, lang)}
              canWrite={canWrite}
            />
          ) : (
            <div className="empty">{tab === "month" ? "Pick a customer to invoice for the month." : "Pick a trip to bill, or an invoice to settle."}</div>
          )}
        </div>
      </div>
      {printData ? <PrintSheet detail={printData} lang={printLang} onDone={() => setPrintData(null)} /> : null}
    </>
  );
}

function RaiseInvoicePanel({
  trip,
  rig,
  balanceBy,
  onRaised,
  canWrite,
}: {
  trip: BillableTrip;
  // Truck, trailer and driver, on one line.
  rig: string;
  // The customer is billed by period after an advance ("monthly" or
  // "biweekly"): only the advance is raised here.
  balanceBy: "monthly" | "biweekly" | null;
  onRaised: (invoiceId: string) => Promise<void>;
  canWrite: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Defaults to the company's today, the date the invoice would get anyway;
  // set an earlier one when raising an invoice late. The server refuses a
  // future date or one before the stage being billed (loading / POD).
  const timeZone = useCompanyTimeZone();
  const todayLocal = today(timeZone);
  const [issuedOn, setIssuedOn] = useState(todayLocal);
  // setBusy(true) doesn't disable the buttons until the next render commits,
  // leaving a brief window where a second click (a different milestone's
  // button, or an impatient double-click) could fire its own request before
  // that happens. A ref updates immediately, closing that gap.
  const raisingRef = useRef(false);

  async function raise(seq: number) {
    if (raisingRef.current) return;
    if (!issuedOn) return setNote("Pick the invoice's issue date.");
    raisingRef.current = true;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/invoices/raise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tripId: trip.trip_id, seq, issuedOn }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return setNote(body.error || res.statusText);
      }
      const { id } = await res.json();
      toast.success("Invoice raised");
      await onRaised(id);
    } finally {
      raisingRef.current = false;
      setBusy(false);
    }
  }

  const awaitingPod = trip.milestones_due.some((m) => m.blocked_reason === "awaiting_pod");

  return (
    <>
      <div className="d-head trip-card">
        <div className="r-no">{trip.trip_no}</div>
        <div className="tc-title">{trip.customer}</div>
        <div className="r-sub">{trip.route}</div>
        {rig ? <div className="r-sub">{rig}</div> : null}
        <div className="d-figs">
          <div><div className="k">Freight</div><div className="v">{m2(trip.revenue_usd)}</div></div>
          <div><div className="k">Remaining</div><div className="v">{m2(trip.milestones_due.reduce((s, m) => s + m.amount_usd, 0))}</div></div>
          <div><div className="k">POD</div><div className={"v" + (trip.pod_in_hand ? " pos" : "")}>{trip.pod_in_hand ? "in hand" : "—"}</div></div>
        </div>
      </div>
      <div className="d-sec">
        <h3>Raise</h3>
        {note ? <div className="note bad">{note}</div> : null}
        {canWrite ? (
          <>
            <div className="field">
              <label htmlFor="rIssued">Issue date</label>
              <input id="rIssued" type="date" max={todayLocal} value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} />
              {issuedOn && issuedOn !== todayLocal ? (
                <div className="hint">Dated {issuedOn}; due date counts from it.</div>
              ) : null}
            </div>
            <div className="acts">
              {trip.milestones_due.map((m) => (
                <button
                  key={m.seq}
                  className={"act" + (m.blocked_reason === "awaiting_pod" ? " go" : "")}
                  disabled={busy || !m.raisable}
                  onClick={() => raise(m.seq)}
                >
                  {m.label} ({m2(m.amount_usd)})
                </button>
              ))}
            </div>
            {awaitingPod ? (
              <div className="d-hint" style={{ marginTop: 10 }}>
                That milestone stays locked until the POD is marked received.
              </div>
            ) : null}
            {balanceBy ? (
              <div className="d-hint" style={{ marginTop: 10 }}>
                {trip.customer} is billed {balanceBy === "monthly" ? "monthly" : "bi-weekly"}: only the advance is invoiced here. The rest goes on their {balanceBy === "monthly" ? "monthly" : "bi-weekly"} invoice (By period tab) once the trip is delivered.
              </div>
            ) : null}
          </>
        ) : (
          <div className="d-hint">You have read-only access to billing.</div>
        )}
      </div>
    </>
  );
}

function InvoiceDetailPanel({
  invoiceId,
  ar,
  onChanged,
  onPrint,
  canWrite,
}: {
  invoiceId: string;
  ar: ArInvoice[];
  onChanged: () => Promise<void>;
  onPrint: (lang: PrintLang) => void;
  canWrite: boolean;
}) {
  const i = ar.find((x) => x.id === invoiceId);
  const hasBank = !!useCompany().bank_details?.trim();
  const [showCancel, setShowCancel] = useState(false);
  const [reason, setReason] = useState("");
  const [cancelNote, setCancelNote] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [payAmt, setPayAmt] = useState(i ? Number(i.outstanding).toFixed(2) : "");
  const timeZone = useCompanyTimeZone();
  const [payDate, setPayDate] = useState(today(timeZone));
  const [payMethod, setPayMethod] = useState("Bank transfer");
  const [payRef, setPayRef] = useState("");
  const [payNote, setPayNote] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [payments, setPayments] = useState<InvoiceDetail["payments"] | null>(null);
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [removed, setRemoved] = useState<InvoiceDetail["removedPayments"]>([]);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  const [removeNote, setRemoveNote] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [printLang, setPrintLang] = useState<PrintLang>("en");
  const cashAccount = useCashAccountChoice("in", i?.currency ?? "USD");

  // The amount box follows what's outstanding, so after a payment is
  // recorded or removed it offers the new balance rather than the old one.
  const [amtFor, setAmtFor] = useState(i?.outstanding);
  if (i && i.outstanding !== amtFor) {
    setAmtFor(i.outstanding);
    setPayAmt(Number(i.outstanding).toFixed(2));
  }

  async function loadPayments() {
    const res = await fetch(`/api/invoices/${invoiceId}`);
    const body: InvoiceDetail | null = res.ok ? await res.json() : null;
    setDetail(body);
    setPayments(body?.payments ?? []);
    setRemoved(body?.removedPayments ?? []);
    // Defaults to French for a DRC customer (country "CD") -- still just
    // a default, overridable with the EN/FR toggle before printing.
    setPrintLang(body?.invoice.customers?.country === "CD" ? "fr" : "en");
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetching this invoice's payment history when the selected invoice changes
    setPayments(null);
    loadPayments();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally re-runs only when invoiceId changes; loadPayments is recreated every render
  }, [invoiceId]);

  if (!i) return null;

  const cancelled = i.status === "cancelled";
  const settled = Number(i.outstanding) <= 0;
  const paid = Number(i.paid) || 0;

  async function confirmCancel() {
    if (!reason.trim()) return setCancelNote("A reason is required.");
    setCancelling(true);
    const res = await fetch(`/api/invoices/${invoiceId}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    setCancelling(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setCancelNote(body.error || res.statusText);
    }
    toast.success("Invoice cancelled");
    setShowCancel(false);
    await onChanged();
  }

  async function recordPayment(e: FormEvent) {
    e.preventDefault();
    const amt = parseFloat(payAmt);
    if (isNaN(amt) || amt <= 0) return setPayNote("Enter an amount greater than zero.");
    setPaying(true);
    setPayNote(null);
    const res = await fetch(`/api/invoices/${invoiceId}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: amt, receivedOn: payDate, method: payMethod, reference: payRef.trim() || null, cashAccountId: cashAccount.submitted }),
    });
    setPaying(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setPayNote("Couldn't record it: " + (body.error || res.statusText));
    }
    toast.success("Payment recorded");
    await onChanged();
    await loadPayments();
  }

  function askRemove(paymentId: string) {
    setRemovingId(paymentId);
    setRemoveReason("");
    setRemoveNote(null);
  }

  async function confirmRemove() {
    if (!removingId) return;
    if (!removeReason.trim()) return setRemoveNote("A reason is required.");
    setRemoveBusy(true);
    setRemoveNote(null);
    const res = await fetch(`/api/invoices/${invoiceId}/payments/${removingId}/remove`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: removeReason.trim() }),
    });
    setRemoveBusy(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setRemoveNote("Couldn't remove it: " + (body.error || res.statusText));
    }
    toast.success("Payment removed");
    setRemovingId(null);
    await onChanged();
    await loadPayments();
  }

  const toRemove = payments?.find((p) => p.id === removingId) ?? null;
  // A per-trip invoice's trip: what went on it, under the header.
  const detailTrips = detail ? Object.values(detail.trips) : [];
  const oneTrip = !i.period_start && detailTrips.length === 1 ? detailTrips[0] : null;

  return (
    <>
      <div className="d-head trip-card">
        <div className="tc-top">
          <span className="r-no">{i.invoice_no}</span>
          {cancelled ? <span className="pill bad">cancelled</span> : settled ? <span className="pill good">settled</span> : i.days_overdue > 0 ? <span className="pill bad">{i.days_overdue}d overdue</span> : null}
        </div>
        <div className="tc-title">{i.customer}</div>
        <div className="r-sub">
          {i.period_start
            ? `${i.invoice_type === "biweekly" ? "Bi-weekly" : "Monthly"} · ${periodLabel(i.period_start, i.period_end ?? i.period_start)} · ${i.trip_count} trip${i.trip_count === 1 ? "" : "s"}`
            : `${lab(i.invoice_type)} · ${i.trips || ""}`}
        </div>
        {oneTrip && rigLine(oneTrip) ? <div className="r-sub">{rigLine(oneTrip)}</div> : null}
        <div className="d-figs">
          <div><div className="k">Invoiced</div><div className="v">{m2(i.total_due, i.currency)}</div></div>
          <div><div className="k">Paid</div><div className="v pos">{m2(i.paid, i.currency)}</div></div>
          <div><div className="k">Outstanding</div><div className={"v " + (settled ? "pos" : i.days_overdue > 0 ? "bad" : "")}>{m2(i.outstanding, i.currency)}</div></div>
        </div>
      </div>
      {cancelled ? (
        <div className="d-sec">
          <h3>Cancelled</h3>
          <div className="d-hint">{i.cancelled_at ? dayIn(timeZone)(i.cancelled_at) : ""} — {i.cancel_reason || "no reason recorded"}</div>
        </div>
      ) : null}
      <div className="d-sec">
        <div className="acts">
          <button type="button" className={"chip" + (printLang === "en" ? " on" : "")} onClick={() => setPrintLang("en")}>EN</button>
          <button type="button" className={"chip" + (printLang === "fr" ? " on" : "")} onClick={() => setPrintLang("fr")}>FR</button>
          <button className="act" onClick={() => onPrint(printLang)}>Print / PDF</button>
          {!cancelled && paid === 0 && canWrite ? (
            <button className="act" style={{ borderColor: "var(--alert)", color: "var(--alert)" }} onClick={() => setShowCancel(true)}>
              Cancel invoice
            </button>
          ) : null}
        </div>
        {!hasBank ? (
          <div className="d-hint" style={{ marginTop: 9 }}>
            Your bank details aren&apos;t set, so this invoice prints without them. An owner or admin can add them in Admin → Company.
          </div>
        ) : null}
        {!cancelled && paid > 0 ? (
          <div className="d-hint" style={{ marginTop: 9 }}>
            Can&apos;t be cancelled — {m2(paid, i.currency)} has already been recorded against it.
            {canWrite ? " If a payment was recorded by mistake, remove it below first." : ""}
          </div>
        ) : null}
        {showCancel && canWrite ? (
          <div className="panel-body" style={{ background: "#FAEFEC", borderTop: "1px solid var(--alert)", marginTop: 9 }}>
            {cancelNote ? <div className="note bad">{cancelNote}</div> : null}
            <div className="field">
              <label htmlFor="cReason">Reason for cancelling</label>
              <input id="cReason" type="text" placeholder="e.g. raised against the wrong customer" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
            <button className="primary" style={{ background: "var(--alert)" }} disabled={cancelling} onClick={confirmCancel}>
              {cancelling ? "Cancelling…" : "Confirm cancellation"}
            </button>
            <button className="ghost" onClick={() => setShowCancel(false)}>Never mind</button>
          </div>
        ) : null}
      </div>
      {i.trip_count > 1 && detail ? (
        <div className="d-sec">
          <h3>Trips</h3>
          <InvoiceTrips lines={detail.lines} trips={detail.trips} currency={i.currency} />
        </div>
      ) : null}
      <div className="d-sec">
        <h3>Terms</h3>
        <div className="d-kv"><span>Issued</span><span>{i.issued_on}</span></div>
        <div className="d-kv"><span>Due</span><span>{i.due_on}{i.days_overdue > 0 ? ` · ${i.days_overdue}d overdue` : ""}</span></div>
        <div className="d-kv"><span>Ageing</span><span>{i.bucket}</span></div>
      </div>
      <div className="d-sec">
        <h3>Payments received</h3>
        {payments === null ? (
          <div className="d-hint">Loading…</div>
        ) : payments.length ? (
          <ul className="list" style={{ maxHeight: 220 }}>
            {payments.map((p) => (
              <li key={p.id} className={p.id === removingId ? "sel" : undefined}>
                <div>
                  <div className="r-no">{p.method || "—"}</div>
                  <div className="r-mono">{p.received_on}{p.reference ? " · " + p.reference : ""}</div>
                </div>
                <div className="r-right">
                  <div className="r-amt pos">{m2(p.amount, p.currency)}</div>
                  {canWrite && !cancelled ? (
                    <button type="button" className="act sm bad" style={{ marginTop: 6 }} onClick={() => askRemove(p.id)} aria-label={`Remove the ${m2(p.amount, p.currency)} payment received ${p.received_on}`}>
                      Remove
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="d-hint">No payments recorded yet.</div>
        )}
        {toRemove && canWrite ? (
          <div className="panel-body" style={{ background: "#FAEFEC", borderTop: "1px solid var(--alert)", marginTop: 9 }}>
            {removeNote ? <div className="note bad">{removeNote}</div> : null}
            <div className="d-hint" style={{ marginBottom: 9 }}>
              Remove the {m2(toRemove.amount, toRemove.currency)} payment received {toRemove.received_on}? The invoice goes back to owing it
              {toRemove.cash_account_id ? ", and it comes off the cashbook account it was received into" : ""}. Record it again afterwards if the money did come in, with the right amount and date.
            </div>
            <div className="field">
              <label htmlFor="rmReason">Reason for removing</label>
              <input id="rmReason" type="text" placeholder="e.g. wrong date — re-entering as two payments" value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} />
            </div>
            <button className="primary" style={{ background: "var(--alert)" }} disabled={removeBusy} onClick={confirmRemove}>
              {removeBusy ? "Removing…" : "Remove payment"}
            </button>
            <button className="ghost" onClick={() => setRemovingId(null)}>Never mind</button>
          </div>
        ) : null}
      </div>
      {removed.length ? (
        <div className="d-sec">
          <h3>Removed payments</h3>
          {removed.map((r, idx) => (
            <div key={idx} className="d-hint" style={{ marginTop: idx ? 7 : 0 }}>
              {r.payment || "A payment"} — removed {dayIn(timeZone)(r.at)} by {r.by}: {r.reason || "no reason recorded"}
            </div>
          ))}
        </div>
      ) : null}
      {!settled && canWrite ? (
        <form className="panel-body" onSubmit={recordPayment}>
          {payNote ? <div className="note bad">{payNote}</div> : null}
          <div className="row">
            <div className="field"><label htmlFor="pAmt">Amount</label><input id="pAmt" type="number" step="0.01" min="0" value={payAmt} onChange={(e) => setPayAmt(e.target.value)} /></div>
            <div className="field"><label htmlFor="pDate">Received on</label><input id="pDate" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} /></div>
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="pMethod">Method</label>
              <select id="pMethod" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                <option>Bank transfer</option><option>Cash</option><option>Mobile money</option><option>Cheque</option>
              </select>
            </div>
            <div className="field"><label htmlFor="pRef">Reference</label><input id="pRef" type="text" value={payRef} onChange={(e) => setPayRef(e.target.value)} /></div>
          </div>
          <CashAccountField id="pAccount" direction="in" currency={i.currency} choice={cashAccount} />
          <button className="primary settle" type="submit" disabled={paying}>{paying ? "Recording…" : "Record payment"}</button>
        </form>
      ) : null}
    </>
  );
}

// Under a per-trip invoice's totals: the trip's whole account -- its agreed
// freight, each stage invoiced (on loading, on delivery…) with what has been
// received on it, whatever isn't invoiced yet, and the balance left to pay.
// Left off when the trip has one invoice for the whole freight: the totals
// above already say it all.
// A per-trip invoice's trip, under "Invoice to": the truck (plate and the
// company's alias for it), the trailer that went, the driver, the dates and
// the cargo -- what a customer checks against their gate and delivery
// records. All from the trip, so a reprint always matches it; the parts
// a trip hasn't got (no delivery yet, no trailer recorded) are left out.
function Shipment({ trip, lang, printDay }: { trip: LineTrip; lang: PrintLang; printDay: (day: string | null) => string }) {
  const timeZone = useCompanyTimeZone();
  const items: [string, string][] = (
    [
      [t(lang, "truck"), truckName(trip.horse_reg, trip.fleet_no)],
      [t(lang, "trailer"), trip.trailer_reg ?? ""],
      [t(lang, "driver"), trip.driver ?? ""],
      [t(lang, "container"), trip.container_no ?? ""],
      [t(lang, "loaded"), trip.actual_load_date ? printDay(trip.actual_load_date) : ""],
      [t(lang, "delivered"), trip.actual_delivery_at ? printDay(dayIn(timeZone)(trip.actual_delivery_at)) : ""],
      [t(lang, "cargo"), trip.commodity ?? ""],
    ] as [string, string][]
  ).filter(([, v]) => v.trim());
  const cargoLabel = t(lang, "cargo");
  return (
    <section className="shipment">
      <h4>{t(lang, "shipment")} · {trip.trip_no} <span className="ship-route">{trip.origin} → {trip.destination}</span></h4>
      <dl>
        {items.map(([k, v]) => (
          <div key={k} className={k === cargoLabel ? "wide" : undefined}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
    </section>
  );
}

function TripAccount({ trip, currency, lang, printDay }: { trip: LineTrip; currency: string; lang: PrintLang; printDay: (day: string | null) => string }) {
  const timeZone = useCompanyTimeZone();
  const cents = (n: number) => Math.round(n * 100) / 100;
  const rows = trip.account ?? [];
  const invoiced = cents(rows.reduce((s, r) => s + Number(r.amount), 0));
  const notYet = Math.max(0, cents(Number(trip.revenue_usd) - invoiced));
  if (rows.length < 2 && notYet < 0.01) return null;
  const total = cents(invoiced + notYet);
  const received = cents(rows.reduce((s, r) => s + Number(r.received), 0));
  const balance = cents(total - received);

  return (
    <section className="trip-acct">
      <div className="sec-title">{t(lang, "trip_account")} · {trip.trip_no}</div>
      <div className="sec-note">
        {trip.origin} → {trip.destination} · {t(lang, "agreed_freight")} {m2(trip.revenue_usd, currency)} · {t(lang, "as_at")} {printDate(lang, today(timeZone))}
      </div>
      <table>
        <thead>
          <tr>
            <th>{t(lang, "stage")}</th>
            <th>{t(lang, "invoice")}</th>
            <th>{t(lang, "issued_col")}</th>
            <th className="num">{t(lang, "amount")}</th>
            <th className="num">{t(lang, "received_col")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.invoice_id} className={r.this_invoice ? "this" : undefined}>
              <td>{invoiceTypeLabel(lang, r.stage)}</td>
              <td>
                {r.invoice_no}
                {r.this_invoice ? <span className="inv-sub"> ({t(lang, "this_invoice")})</span> : null}
              </td>
              <td>{printDay(r.issued_on)}</td>
              <td className="num">{m2(r.amount, currency)}</td>
              <td className="num">
                {r.received > 0 ? m2(r.received, currency) : "—"}
                {r.received > 0 && r.last_paid_on ? <div className="inv-sub">{t(lang, "received_on")} {printDay(r.last_paid_on)}</div> : null}
              </td>
            </tr>
          ))}
          {notYet >= 0.01 ? (
            <tr>
              <td colSpan={3}>{t(lang, "not_yet_invoiced")}</td>
              <td className="num">{m2(notYet, currency)}</td>
              <td className="num">—</td>
            </tr>
          ) : null}
          <tr className="sum">
            <td colSpan={3}>{t(lang, "trip_total")}</td>
            <td className="num">{m2(total, currency)}</td>
            <td className="num">{m2(received, currency)}</td>
          </tr>
        </tbody>
      </table>
      <div className="trip-acct-left">
        <span>{balance < 0 ? t(lang, "credit_on_trip") : t(lang, "balance_to_pay")}</span>
        <span>{m2(Math.abs(balance), currency)}</span>
      </div>
    </section>
  );
}

function PrintSheet({ detail, lang, onDone }: { detail: InvoiceDetail; lang: PrintLang; onDone: () => void }) {
  const bank = splitLines(useCompany().bank_details);
  useEffect(() => {
    const handler = () => onDone();
    window.addEventListener("afterprint", handler);
    return () => window.removeEventListener("afterprint", handler);
  }, [onDone]);

  const timeZone = useCompanyTimeZone();
  const { invoice: inv, lines, payments, trips } = detail;
  const rec = payments.reduce((s, p) => s + Number(p.amount), 0);
  const c = inv.customers;
  const monthly = !!inv.period_start;
  // A customer without terms of its own: when this invoice is due (from
  // the customer's payment days), not any one company's usual split.
  const dueBy = `${t(lang, "payment_due_by")} ${printDate(lang, inv.due_on)}.`;
  const defaultTerms = monthly
    ? `${t(lang, inv.invoice_type === "biweekly" ? "biweekly_terms" : "monthly_terms")} ${dueBy}`
    : dueBy;
  const locale = lang === "fr" ? "fr-FR" : "en-GB";
  // Kept on one line in the narrow dates column: "24 Nov 2026".
  const printDay = (day: string | null) => (day ? printDate(lang, day).replace(/ /g, "\u00a0") : "—");
  const withEarlier = lines.some((l) => l.trip_id && trips[l.trip_id]?.invoiced_before > 0);

  return createPortal(
    <div id="sheet">
      <div className="ih">
        <Letterhead />
        <div className="im">
          <div className="big">{t(lang, "invoice")}</div>
          <b>{inv.invoice_no}</b><br />{t(lang, "issued")} {printDate(lang, inv.issued_on)}<br />{t(lang, "due")} {printDate(lang, inv.due_on)}
        </div>
      </div>
      <div className="parties">
        <div>
          <h4>{t(lang, "invoice_to")}</h4>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{c?.name || ""}</div>
          <div style={{ fontSize: 12, color: "#333" }}>
            {countryName(lang, c?.country)}
            {c?.tpin ? <>{" "}<br />TPIN {c.tpin}</> : null}
            {c?.contact_email ? <><br />{c.contact_email}</> : null}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <h4>{t(lang, monthly ? "period" : "stage")}</h4>
          <div style={{ fontSize: 13 }}>
            {monthly ? periodLabel(inv.period_start!, inv.period_end ?? inv.period_start!, locale) : invoiceTypeLabel(lang, inv.invoice_type)}
          </div>
        </div>
      </div>
      {!monthly
        ? [...new Set(lines.map((l) => l.trip_id).filter((x): x is string => !!x))].map((id) =>
            trips[id] ? <Shipment key={id} trip={trips[id]} lang={lang} printDay={printDay} /> : null,
          )
        : null}
      {monthly ? (
        <table className="month-lines">
          <thead>
            <tr>
              <th>{t(lang, "trip")}</th>
              <th>{t(lang, "dates")}</th>
              <th>{t(lang, "truck_driver")}</th>
              {withEarlier ? <th className="num">{t(lang, "freight")}</th> : null}
              {withEarlier ? <th className="num">{t(lang, "invoiced_before")}</th> : null}
              <th className="num">{t(lang, "amount")}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, idx) => {
              const tr = l.trip_id ? trips[l.trip_id] : undefined;
              const cargo = [tr?.commodity, tr?.container_no ? `${t(lang, "container")} ${tr.container_no}` : null].filter(Boolean).join(" · ");
              const truck = truckName(tr?.horse_reg, tr?.fleet_no);
              return (
                <tr key={idx}>
                  <td>
                    <b className="keep">{tr?.trip_no ?? l.description}</b>
                    {tr ? <div className="inv-route">{tr.origin} → {tr.destination}</div> : null}
                    {cargo ? <div className="inv-sub">{cargo}</div> : null}
                  </td>
                  <td>
                    {t(lang, "loaded")} {printDay(tr?.actual_load_date ?? null)}
                    <div className="inv-sub">{t(lang, "delivered")} {printDay(tr?.actual_delivery_at ? dayIn(timeZone)(tr.actual_delivery_at) : null)}</div>
                  </td>
                  <td>
                    <span className="keep">{truck || "—"}</span>
                    {tr?.trailer_reg ? <div className="inv-sub">{t(lang, "trailer")} <span className="keep">{tr.trailer_reg}</span></div> : null}
                    {tr?.driver ? <div className="inv-sub">{tr.driver}</div> : null}
                  </td>
                  {withEarlier ? <td className="num">{m2(Number(l.line_total) + (tr?.invoiced_before ?? 0), inv.currency)}</td> : null}
                  {withEarlier ? <td className="num">{tr?.invoiced_before ? `− ${m2(tr.invoiced_before, inv.currency)}` : "—"}</td> : null}
                  <td className="num">{m2(l.line_total, inv.currency)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <table>
          <thead><tr><th>{t(lang, "description")}</th><th className="num">{t(lang, "qty")}</th><th className="num">{t(lang, "rate")}</th><th className="num">{t(lang, "amount")}</th></tr></thead>
          <tbody>
            {lines.map((l, idx) => (
              <tr key={idx}>
                <td>{l.description}</td>
                <td className="num">{Number(l.quantity)}</td>
                <td className="num">{m2(l.unit_price, inv.currency)}</td>
                <td className="num">{m2(l.line_total, inv.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="totals">
        <div><span>{t(lang, "subtotal")}</span><span>{m2(inv.subtotal, inv.currency)}</span></div>
        {rec > 0 ? <div><span>{t(lang, "received_to_date")}</span><span>− {m2(rec, inv.currency)}</span></div> : null}
        <div className="due"><span>{t(lang, "amount_due")}</span><span>{m2(Number(inv.total_due) - rec, inv.currency)}</span></div>
      </div>
      {!monthly
        ? [...new Set(lines.map((l) => l.trip_id).filter((x): x is string => !!x))].map((id) =>
            trips[id] ? <TripAccount key={id} trip={trips[id]} currency={inv.currency} lang={lang} printDay={printDay} /> : null,
          )
        : null}
      <div className="terms">
        <b>{t(lang, "payment_terms")}</b><br />{c?.payment_terms || defaultTerms}
        {/* Left off until the company's bank details are entered (Admin -> Company). */}
        {bank.length ? (
          <>
            <br /><br />
            <b>{t(lang, "remit_to")}</b><br />{bank.map((line, idx) => <span key={idx}>{line}<br /></span>)}
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
