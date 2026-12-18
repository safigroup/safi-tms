"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { dayIn, m0, m2, rigLine, today, truckName } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import { useCompany } from "@/lib/components/Company";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { CashAccountField, useCashAccountChoice } from "@/lib/components/CashAccountField";
import { periodLabel } from "@/lib/billing/periodic";
import { invoiceTypeLabel, type PrintLang } from "@/lib/print/translations";
import type { ArInvoice, BoardTrip, BootstrapPayload } from "@/lib/types";
import { BillDialog } from "./dialog";
import { InvoicePreview, type InvoiceDetail } from "./document";

// ---------------------------------------------------------------------------
// Billing -> Invoices: every invoice, unpaid first. An ageing bar to click,
// status chips, a search that also finds a trip's truck and driver, and a
// row opens the invoice in a pop-up.

type Status = "unpaid" | "overdue" | "settled" | "cancelled" | "all";
type Age = "current" | "1-30" | "31-60" | "60+";
type Sort = "late" | "new" | "customer" | "big";

const AGES: { key: Age; label: string; cls: string }[] = [
  { key: "current", label: "Not yet due", cls: "a0" },
  { key: "1-30", label: "1–30 days late", cls: "a1" },
  { key: "31-60", label: "31–60 days late", cls: "a2" },
  { key: "60+", label: "Over 60 days late", cls: "a3" },
];

const unpaid = (i: ArInvoice) => i.status !== "cancelled" && Number(i.outstanding) > 0;

const STATUSES: [Status, string, (i: ArInvoice) => boolean][] = [
  ["unpaid", "Unpaid", unpaid],
  ["overdue", "Overdue", (i) => unpaid(i) && i.days_overdue > 0],
  ["settled", "Paid", (i) => i.status !== "cancelled" && Number(i.outstanding) <= 0],
  ["cancelled", "Cancelled", (i) => i.status === "cancelled"],
  ["all", "All", () => true],
];

const PAGE = 60;

// What an invoice's status pill says, and its colour.
export function invoiceState(i: ArInvoice, todayIso: string): { label: string; cls: string } {
  if (i.status === "cancelled") return { label: "Cancelled", cls: "bl-plain" };
  if (Number(i.outstanding) <= 0) return { label: "Paid", cls: "good" };
  const d = i.days_overdue;
  if (d > 60) return { label: `${d} days late`, cls: "bad" };
  if (d > 30) return { label: `${d} days late`, cls: "bl-late2" };
  if (d > 0) return { label: `${d} day${d === 1 ? "" : "s"} late`, cls: "warn" };
  const left = Math.round((Date.parse(`${i.due_on}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86400000);
  return { label: left <= 0 ? "Due today" : `Due in ${left} day${left === 1 ? "" : "s"}`, cls: "bl-plain" };
}

// The trips on an invoice and what carried them, from the shared data.
export function invoiceTrips(i: ArInvoice, boardByNo: Map<string, BoardTrip>) {
  const nos = (i.trips ?? "").split(", ").filter(Boolean);
  return nos.map((no) => boardByNo.get(no)).filter((b): b is BoardTrip => !!b);
}

export function InvoicesTab({
  data,
  justRaised,
  onDismissRaised,
  onOpen,
}: {
  data: BootstrapPayload;
  justRaised: string[];
  onDismissRaised: () => void;
  onOpen: (id: string) => void;
}) {
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const [status, setStatus] = useState<Status>("unpaid");
  const [age, setAge] = useState<Age | null>(null);
  const [sort, setSort] = useState<Sort>("late");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const boardByNo = useMemo(() => new Map(data.board.map((b) => [b.trip_no, b])), [data.board]);

  // The ageing bar, in the currency most is owed in (another currency's
  // total is named under it).
  const open = data.ar.filter(unpaid);
  const byCurrency = new Map<string, number>();
  for (const i of open) byCurrency.set(i.currency, (byCurrency.get(i.currency) ?? 0) + Number(i.outstanding));
  const currencies = [...byCurrency.entries()].sort((a, b) => b[1] - a[1]);
  const main = currencies[0]?.[0] ?? "USD";
  const ageOf = (k: Age) => open.filter((i) => i.currency === main && i.bucket === k);
  const ageSum = (k: Age) => ageOf(k).reduce((s, i) => s + Number(i.outstanding), 0);
  const mainTotal = AGES.reduce((s, a) => s + ageSum(a.key), 0);

  const statusFn = STATUSES.find((s) => s[0] === status)![2];
  const needle = q.trim().toLowerCase();
  const searchText = (i: ArInvoice) =>
    [
      i.invoice_no,
      i.customer,
      i.trips,
      invoiceTypeLabel("en", i.invoice_type),
      i.period_start ? periodLabel(i.period_start, i.period_end ?? i.period_start) : "",
      ...invoiceTrips(i, boardByNo).flatMap((b) => [b.fleet_no, b.horse_reg, b.trailer_reg, b.driver]),
    ]
      .join(" ")
      .toLowerCase();
  const rows = data.ar
    .filter((i) => (age ? unpaid(i) && i.currency === main && i.bucket === age : statusFn(i)))
    .filter((i) => !needle || searchText(i).includes(needle))
    .sort((a, b) => {
      if (sort === "new") return b.issued_on.localeCompare(a.issued_on) || b.invoice_no.localeCompare(a.invoice_no);
      if (sort === "customer") return a.customer.localeCompare(b.customer) || a.due_on.localeCompare(b.due_on);
      if (sort === "big") return Number(b.outstanding) - Number(a.outstanding) || Number(b.total_due) - Number(a.total_due);
      // Most overdue first: unpaid ones by their due date, then the rest, newest first.
      const ua = unpaid(a) ? 0 : 1;
      const ub = unpaid(b) ? 0 : 1;
      return ua - ub || (ua ? b.issued_on.localeCompare(a.issued_on) : a.due_on.localeCompare(b.due_on)) || a.invoice_no.localeCompare(b.invoice_no);
    });
  const shown = rows.slice(0, limit);
  const totals = new Map<string, number>();
  for (const i of rows) if (i.status !== "cancelled") totals.set(i.currency, (totals.get(i.currency) ?? 0) + Number(i.outstanding));
  const raised = justRaised.map((id) => data.ar.find((i) => i.id === id)).filter((i): i is ArInvoice => !!i);

  return (
    <div className="bl-stack">
      {raised.length ? (
        <div className="note good bl-raised" role="status">
          <span>Raised {raised.length === 1 ? "an invoice" : `${raised.length} invoices`}. Open {raised.length === 1 ? "it" : "each"} to print:</span>
          <span className="rec-filters">
            {raised.map((i) => <button key={i.id} type="button" className="chip" onClick={() => onOpen(i.id)}>{i.invoice_no}</button>)}
          </span>
          <button type="button" className="rec-btn link-bad bl-dismiss" onClick={onDismissRaised}>Dismiss</button>
        </div>
      ) : null}

      <section className="panel bl-panel bl-age-panel" aria-labelledby="blAge">
        <div className="bl-age-head">
          <h2 id="blAge" className="bl-h">Unpaid, by how late</h2>
          <span className="bl-note">{open.length ? "Click a part to show only those invoices." : "Nothing unpaid."}</span>
        </div>
        {mainTotal > 0 ? (
          <>
            <div className="bl-age" role="group" aria-label={`Unpaid in ${main}, by how late`}>
              {AGES.map((a) => {
                const v = ageSum(a.key);
                return v > 0 ? (
                  <button
                    key={a.key}
                    type="button"
                    className={"bl-seg " + a.cls + (age === a.key ? " on" : "")}
                    style={{ flexGrow: v }}
                    aria-pressed={age === a.key}
                    aria-label={`${a.label}: ${m0(v, main)}`}
                    onClick={() => { setAge(age === a.key ? null : a.key); setLimit(PAGE); }}
                  />
                ) : null;
              })}
            </div>
            <div className="bl-age-legend">
              {AGES.map((a) => {
                const n = ageOf(a.key).length;
                return (
                  <button
                    key={a.key}
                    type="button"
                    className={"bl-leg" + (age === a.key ? " on" : "")}
                    aria-pressed={age === a.key}
                    disabled={!n}
                    onClick={() => { setAge(age === a.key ? null : a.key); setLimit(PAGE); }}
                  >
                    <span className={"bl-dot " + a.cls} aria-hidden="true" />
                    <span>
                      <span className="bl-leg-k">{a.label}</span>
                      <span className="rec-num">{m0(ageSum(a.key), main)} · {n}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {currencies.length > 1 ? (
              <div className="bl-note">Also unpaid: {currencies.slice(1).map(([c, v]) => m0(v, c)).join(", ")}.</div>
            ) : null}
          </>
        ) : null}
      </section>

      <section className="panel bl-panel" aria-label="Invoices">
        <div className="rec-tools">
          <label className="rec-sr" htmlFor="blInvSearch">Search invoices</label>
          <input id="blInvSearch" type="search" placeholder="Invoice, customer, trip, plate or driver" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} />
          <div className="rec-filters" role="group" aria-label="Show">
            {STATUSES.map(([k, label, fn]) => (
              <button
                key={k}
                type="button"
                className={"chip" + (!age && status === k ? " on" : "")}
                aria-pressed={!age && status === k}
                onClick={() => { setStatus(k); setAge(null); setLimit(PAGE); }}
              >
                {label}<span className="c">{data.ar.filter(fn).length}</span>
              </button>
            ))}
          </div>
          <label className="rec-sr" htmlFor="blSort">Order</label>
          <select id="blSort" className="bl-sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="late">Most overdue first</option>
            <option value="new">Newest first</option>
            <option value="customer">By customer</option>
            <option value="big">Largest first</option>
          </select>
        </div>
        {age ? (
          <div className="bl-filter-note">
            Showing {AGES.find((a) => a.key === age)!.label.toLowerCase()} only.{" "}
            <button type="button" className="bl-linkbtn" onClick={() => setAge(null)}>Show all unpaid</button>
          </div>
        ) : null}
        <div className="rec-scroll">
          <table className="rec-table bl-table">
            <thead>
              <tr>
                <th scope="col" style={{ width: "17%" }}>Invoice</th>
                <th scope="col" style={{ width: "15%" }}>Customer</th>
                <th scope="col" style={{ width: "19%" }}>Trip &amp; truck</th>
                <th scope="col" style={{ width: "9%" }}>Issued</th>
                <th scope="col" style={{ width: "9%" }}>Due</th>
                <th scope="col" style={{ width: "10%", textAlign: "right" }}>Total</th>
                <th scope="col" style={{ width: "10%", textAlign: "right" }}>Outstanding</th>
                <th scope="col" style={{ width: "11%" }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.length ? (
                shown.map((i) => {
                  const st = invoiceState(i, todayIso);
                  const ts = invoiceTrips(i, boardByNo);
                  const paid = Number(i.paid);
                  return (
                    <tr key={i.id} className={"go" + (i.status === "cancelled" ? " off" : "")} onClick={() => onOpen(i.id)}>
                      <td>
                        <button type="button" className="bl-open bl-mono" onClick={(e) => { e.stopPropagation(); onOpen(i.id); }}>{i.invoice_no}</button>
                        <div className="rec-b">
                          {i.period_start ? `${i.invoice_type === "biweekly" ? "Bi-weekly" : "Monthly"} · ${periodLabel(i.period_start, i.period_end ?? i.period_start)}` : invoiceTypeLabel("en", i.invoice_type)}
                        </div>
                      </td>
                      <td data-label="Customer"><div className="rec-a">{i.customer}</div></td>
                      <td data-label="Trip & truck">
                        {ts.length === 1 ? (
                          <>
                            <div className="rec-a bl-mono">{ts[0].trip_no}</div>
                            <div className="rec-b">{[truckName(ts[0].horse_reg, ts[0].fleet_no), ts[0].driver].filter(Boolean).join(" · ")}</div>
                          </>
                        ) : ts.length > 1 ? (
                          <>
                            <div className="rec-a">{ts.length} trips</div>
                            <div className="rec-b">{[...new Set(ts.map((b) => b.fleet_no || b.horse_reg).filter(Boolean))].join(", ")}</div>
                          </>
                        ) : (
                          <div className="rec-a bl-mono">{i.trips || "—"}</div>
                        )}
                      </td>
                      <td data-label="Issued"><span className="bl-day">{dayLabel(i.issued_on)}</span></td>
                      <td data-label="Due"><span className="bl-day">{dayLabel(i.due_on)}</span></td>
                      <td data-label="Total" style={{ textAlign: "right" }}><span className="rec-num">{m2(i.total_due, i.currency)}</span></td>
                      <td data-label="Outstanding" style={{ textAlign: "right" }}>
                        <span className="rec-num bl-strong">{i.status === "cancelled" ? "—" : m2(i.outstanding, i.currency)}</span>
                        {paid > 0 && Number(i.outstanding) > 0 ? <div className="rec-b">{m2(paid, i.currency)} paid</div> : null}
                      </td>
                      <td data-label="Status"><span className={"pill " + st.cls}>{st.label}</span></td>
                    </tr>
                  );
                })
              ) : (
                <tr className="bl-empty"><td colSpan={8}>{needle ? "No invoice matches." : "No invoices here."}</td></tr>
              )}
            </tbody>
            {rows.length ? (
              <tfoot>
                <tr>
                  <td colSpan={6}>
                    {rows.length} invoice{rows.length === 1 ? "" : "s"}
                    {rows.length > shown.length ? (
                      <>
                        {" "}· showing {shown.length}{" "}
                        <button type="button" className="bl-linkbtn" onClick={() => setLimit(rows.length)}>Show all</button>
                      </>
                    ) : null}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {[...totals.entries()].map(([c, v]) => <div key={c} className="rec-num bl-strong">{m2(v, c)}</div>)}
                  </td>
                  <td className="rec-b">outstanding</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One invoice in a pop-up: as it prints, beside what's been paid on it,
// recording or removing a payment, and cancelling it.

export function InvoiceDialog({
  invoiceId,
  data,
  canWrite,
  onClose,
  onChanged,
  onPrint,
}: {
  invoiceId: string;
  data: BootstrapPayload;
  canWrite: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onPrint: (detail: InvoiceDetail, lang: PrintLang) => void;
}) {
  const i = data.ar.find((x) => x.id === invoiceId);
  const timeZone = useCompanyTimeZone();
  const hasBank = !!useCompany().bank_details?.trim();
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [loadNote, setLoadNote] = useState<string | null>(null);
  const [lang, setLang] = useState<PrintLang>("en");
  const [busy, setBusy] = useState(false);

  const [payAmt, setPayAmt] = useState(i ? Number(i.outstanding).toFixed(2) : "");
  const [payDate, setPayDate] = useState(today(timeZone));
  const [payMethod, setPayMethod] = useState("Bank transfer");
  const [payRef, setPayRef] = useState("");
  const [payNote, setPayNote] = useState<string | null>(null);
  const cashAccount = useCashAccountChoice("in", i?.currency ?? "USD");

  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  const [removeNote, setRemoveNote] = useState<string | null>(null);

  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelNote, setCancelNote] = useState<string | null>(null);

  // The amount box follows what's outstanding, so after a payment is
  // recorded or removed it offers the new balance rather than the old one.
  const [amtFor, setAmtFor] = useState(i?.outstanding);
  if (i && i.outstanding !== amtFor) {
    setAmtFor(i.outstanding);
    setPayAmt(Number(i.outstanding).toFixed(2));
  }

  async function load(first = false) {
    const res = await fetch(`/api/invoices/${invoiceId}`);
    if (!res.ok) {
      setLoadNote("Couldn't load this invoice. Close it and try again.");
      return;
    }
    const body: InvoiceDetail = await res.json();
    setDetail(body);
    setLoadNote(null);
    // French for a DRC customer, as a start; the chips change it.
    if (first) setLang(body.invoice.customers?.country === "CD" ? "fr" : "en");
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading the invoice this pop-up shows
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for this invoice
  }, [invoiceId]);

  if (!i) {
    return (
      <BillDialog kicker="Invoice" title="Invoice not found" onClose={onClose}>
        <div className="bl-none">It may have been removed. Close this and look again.</div>
      </BillDialog>
    );
  }

  const cancelled = i.status === "cancelled";
  const settled = Number(i.outstanding) <= 0;
  const paid = Number(i.paid) || 0;
  const st = invoiceState(i, today(timeZone));
  const trips = detail ? Object.values(detail.trips) : [];
  const oneTrip = !i.period_start && trips.length === 1 ? trips[0] : null;
  const payments = detail?.payments ?? null;
  const toRemove = payments?.find((p) => p.id === removingId) ?? null;
  // The time of day each event happened, in the company's time zone.
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });

  async function post(url: string, body: unknown) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    return res.ok ? null : json.error || res.statusText;
  }

  async function recordPayment(e: FormEvent) {
    e.preventDefault();
    const amt = parseFloat(payAmt);
    if (isNaN(amt) || amt <= 0) return setPayNote("Enter an amount greater than zero.");
    setBusy(true);
    setPayNote(null);
    const err = await post(`/api/invoices/${invoiceId}/payments`, { amount: amt, receivedOn: payDate, method: payMethod, reference: payRef.trim() || null, cashAccountId: cashAccount.submitted });
    setBusy(false);
    if (err) return setPayNote("Couldn't record it: " + err);
    toast.success("Payment recorded");
    setPayRef("");
    await onChanged();
    await load();
  }

  async function confirmRemove() {
    if (!removingId) return;
    if (!removeReason.trim()) return setRemoveNote("A reason is required.");
    setBusy(true);
    setRemoveNote(null);
    const err = await post(`/api/invoices/${invoiceId}/payments/${removingId}/remove`, { reason: removeReason.trim() });
    setBusy(false);
    if (err) return setRemoveNote("Couldn't remove it: " + err);
    toast.success("Payment removed");
    setRemovingId(null);
    await onChanged();
    await load();
  }

  async function confirmCancel() {
    if (!cancelReason.trim()) return setCancelNote("A reason is required.");
    setBusy(true);
    setCancelNote(null);
    const err = await post(`/api/invoices/${invoiceId}/cancel`, { reason: cancelReason.trim() });
    setBusy(false);
    if (err) return setCancelNote(err);
    toast.success("Invoice cancelled");
    setShowCancel(false);
    await onChanged();
    await load();
  }

  const what = i.period_start
    ? `${i.invoice_type === "biweekly" ? "Bi-weekly" : "Monthly"} · ${periodLabel(i.period_start, i.period_end ?? i.period_start)} · ${i.trip_count} trip${i.trip_count === 1 ? "" : "s"}`
    : `${invoiceTypeLabel("en", i.invoice_type)} · ${i.trips || ""}`;

  return (
    <BillDialog
      kicker={i.customer}
      title={<span className="bl-title-row"><span className="bl-mono">{i.invoice_no}</span><span className={"pill " + st.cls}>{st.label}</span></span>}
      sub={[what, oneTrip ? rigLine(oneTrip) : ""].filter(Boolean).join(" · ")}
      busy={busy}
      onClose={onClose}
    >
      <div className="bl-split">
        <div className="bl-paper">
          {detail ? <InvoicePreview detail={detail} lang={lang} /> : <div className="bl-none">{loadNote ?? "Loading the invoice…"}</div>}
          <div className="bl-print">
            <button type="button" className={"chip" + (lang === "en" ? " on" : "")} aria-pressed={lang === "en"} onClick={() => setLang("en")}>English</button>
            <button type="button" className={"chip" + (lang === "fr" ? " on" : "")} aria-pressed={lang === "fr"} onClick={() => setLang("fr")}>Français</button>
            <button type="button" className="rec-btn main" disabled={!detail} onClick={() => detail && onPrint(detail, lang)}>Print / PDF</button>
          </div>
          {!hasBank ? <div className="hint">Your bank details aren&apos;t set, so this invoice prints without them. An owner or admin can add them in Admin → Company.</div> : null}
        </div>

        <div className="bl-side wide">
          <div className="bl-figs">
            <div><span className="bl-label">Invoiced</span><span className="rec-num bl-big">{m2(i.total_due, i.currency)}</span></div>
            <div><span className="bl-label">Received</span><span className="rec-num bl-big bl-pos">{m2(paid, i.currency)}</span></div>
            <div><span className="bl-label">Outstanding</span><span className={"rec-num bl-big" + (settled ? " bl-pos" : i.days_overdue > 0 ? " bl-neg" : "")}>{cancelled ? "—" : m2(i.outstanding, i.currency)}</span></div>
          </div>
          <div className="bl-kv">
            <span>Issued {dayLabel(i.issued_on)}</span>
            <span>Due {dayLabel(i.due_on)}</span>
          </div>

          {cancelled ? (
            <div className="note bad">
              Cancelled {i.cancelled_at ? dayLabel(dayIn(timeZone)(i.cancelled_at)) : ""}: {i.cancel_reason || "no reason recorded"}.
            </div>
          ) : null}

          {!settled && !cancelled && canWrite ? (
            <form className="bl-box" onSubmit={recordPayment}>
              <h3 className="bl-h3">Record a payment</h3>
              {payNote ? <div className="note bad">{payNote}</div> : null}
              <div className="bl-2">
                <div className="field"><label htmlFor="blPayAmt">Amount, {i.currency}</label><input id="blPayAmt" type="number" step="0.01" min="0" value={payAmt} onChange={(e) => setPayAmt(e.target.value)} /></div>
                <div className="field"><label htmlFor="blPayDate">Received on</label><input id="blPayDate" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} /></div>
                <div className="field">
                  <label htmlFor="blPayMethod">Method</label>
                  <select id="blPayMethod" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                    <option>Bank transfer</option><option>Cash</option><option>Mobile money</option><option>Cheque</option>
                  </select>
                </div>
                <div className="field"><label htmlFor="blPayRef">Reference</label><input id="blPayRef" type="text" placeholder="e.g. TT number" value={payRef} onChange={(e) => setPayRef(e.target.value)} /></div>
              </div>
              <CashAccountField id="blPayAccount" direction="in" currency={i.currency} choice={cashAccount} />
              <button className="rec-btn main" type="submit" disabled={busy}>{busy ? "Saving…" : `Record payment · ${m2(parseFloat(payAmt) || 0, i.currency)}`}</button>
            </form>
          ) : null}

          <div>
            <h3 className="bl-h3">Payments received</h3>
            {payments === null ? (
              <div className="hint">Loading…</div>
            ) : payments.length ? (
              <ul className="bl-pays">
                {payments.map((p) => (
                  <li key={p.id} className={p.id === removingId ? "sel" : undefined}>
                    <div>
                      <div className="rec-num bl-strong">{m2(p.amount, p.currency)}</div>
                      <div className="rec-b">{[dayLabel(p.received_on), p.method, p.reference].filter(Boolean).join(" · ")}</div>
                    </div>
                    {canWrite && !cancelled ? (
                      <button type="button" className="rec-btn link-bad" onClick={() => { setRemovingId(p.id); setRemoveReason(""); setRemoveNote(null); }} aria-label={`Remove the ${m2(p.amount, p.currency)} payment received ${dayLabel(p.received_on)}`}>
                        Remove
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="hint">No payments recorded yet.</div>
            )}
            {toRemove && canWrite ? (
              <div className="bl-box bl-danger">
                {removeNote ? <div className="note bad">{removeNote}</div> : null}
                <div className="hint">
                  Remove the {m2(toRemove.amount, toRemove.currency)} payment received {dayLabel(toRemove.received_on)}? The invoice goes back to owing it
                  {toRemove.cash_account_id ? ", and it comes off the cashbook account it was received into" : ""}. Record it again afterwards if the money did come in, with the right amount and date.
                </div>
                <div className="field">
                  <label htmlFor="blRmReason">Reason for removing</label>
                  <input id="blRmReason" type="text" placeholder="e.g. wrong date, re-entering as two payments" value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} />
                </div>
                <div className="rec-btns">
                  <button type="button" className="rec-btn bad" disabled={busy} onClick={confirmRemove}>{busy ? "Removing…" : "Remove payment"}</button>
                  <button type="button" className="rec-btn" disabled={busy} onClick={() => setRemovingId(null)}>Keep it</button>
                </div>
              </div>
            ) : null}
          </div>

          {detail?.history?.length ? (
            <div>
              <h3 className="bl-h3">History</h3>
              <ol className="bl-hist">
                {detail.history.map((e, idx) => (
                  <li key={idx} className={"k-" + e.kind}>
                    <span className="bl-hist-when">
                      {e.day ? dayLabel(e.at) : `${dayLabel(dayIn(timeZone)(e.at))}, ${clock.format(new Date(e.at))}`}
                    </span>
                    <span className="bl-hist-what">{e.text}</span>
                    {e.by || e.note ? (
                      <span className="rec-b">{[e.by ? `by ${e.by}` : null, e.note ? `“${e.note}”` : null].filter(Boolean).join(" · ")}</span>
                    ) : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {!cancelled && canWrite ? (
            <div className="bl-cancel">
              {paid > 0 ? (
                <div className="hint">Can&apos;t be cancelled while {m2(paid, i.currency)} is recorded against it. Remove the payment first if it was a mistake.</div>
              ) : showCancel ? (
                <div className="bl-box bl-danger">
                  {cancelNote ? <div className="note bad">{cancelNote}</div> : null}
                  <div className="hint">Its trips go back to To invoice, to be invoiced again. The number isn&apos;t reused.</div>
                  <div className="field">
                    <label htmlFor="blCancelReason">Reason for cancelling</label>
                    <input id="blCancelReason" type="text" placeholder="e.g. raised against the wrong customer" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                  </div>
                  <div className="rec-btns">
                    <button type="button" className="rec-btn bad" disabled={busy} onClick={confirmCancel}>{busy ? "Cancelling…" : "Cancel invoice"}</button>
                    <button type="button" className="rec-btn" disabled={busy} onClick={() => setShowCancel(false)}>Keep it</button>
                  </div>
                </div>
              ) : (
                <button type="button" className="rec-btn link-bad" onClick={() => { setShowCancel(true); setCancelReason(""); setCancelNote(null); }}>Cancel this invoice…</button>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </BillDialog>
  );
}
