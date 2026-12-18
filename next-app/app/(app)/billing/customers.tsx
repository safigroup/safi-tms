"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { m2, today } from "@/lib/format";
import { splitLines } from "@/lib/company";
import { dayLabel } from "@/lib/reports/periods";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { periodLabel, type BillingCycle } from "@/lib/billing/periodic";
import { countryName, invoiceTypeLabel, payMethodLabel, printDate, printSpan, t, type PrintLang } from "@/lib/print/translations";
import type { ArInvoice, BootstrapPayload, Customer } from "@/lib/types";
import { BillDialog } from "./dialog";

const cents = (n: number) => Math.round(n * 100) / 100;

const BILLED: Record<BillingCycle, string> = {
  per_trip: "Per trip",
  monthly: "Monthly",
  monthly_advance: "Monthly, advance per trip",
  biweekly: "Bi-weekly",
  biweekly_advance: "Bi-weekly, advance per trip",
};

type LastPayment = { customer_id: string; received_on: string; amounts: Record<string, number> };

// ---------------------------------------------------------------------------
// Billing -> Customers: what each customer owes, how much of it is late,
// their oldest unpaid invoice and when they last paid; a row opens their
// statement.

type Filter = "owing" | "late" | "all";

// Who owes what. invoiceCustomer (GET /api/billing/customers) says whose
// each unpaid invoice is; until it's in, invoices are matched by name.
export function customerBalances(data: BootstrapPayload, invoiceCustomer: Record<string, string> | null = null) {
  const byCustomer = new Map<string, ArInvoice[]>();
  for (const i of data.ar) {
    if (i.status === "cancelled" || Number(i.outstanding) <= 0) continue;
    const id = invoiceCustomer?.[i.id] ?? data.customers.find((c) => c.name === i.customer)?.id;
    if (!id) continue;
    byCustomer.set(id, [...(byCustomer.get(id) ?? []), i]);
  }
  return data.customers
    .filter((c) => c.is_active || byCustomer.has(c.id))
    .map((c) => {
      const open = byCustomer.get(c.id) ?? [];
      const owes = new Map<string, number>();
      const late = new Map<string, number>();
      for (const i of open) {
        owes.set(i.currency, cents((owes.get(i.currency) ?? 0) + Number(i.outstanding)));
        if (i.days_overdue > 0) late.set(i.currency, cents((late.get(i.currency) ?? 0) + Number(i.outstanding)));
      }
      const oldest = open.slice().sort((a, b) => a.issued_on.localeCompare(b.issued_on))[0] ?? null;
      const owesMain = Math.max(0, ...owes.values());
      const lateMain = Math.max(0, ...late.values());
      return { c, open, owes, late, oldest, owesMain, lateMain };
    });
}

export function CustomersTab({ data, onStatement }: { data: BootstrapPayload; onStatement: (customerId: string) => void }) {
  const [last, setLast] = useState<Map<string, LastPayment> | null>(null);
  const [owners, setOwners] = useState<Record<string, string> | null>(null);
  const [filter, setFilter] = useState<Filter>("owing");
  const [q, setQ] = useState("");

  useEffect(() => {
    let live = true;
    fetch("/api/billing/customers")
      .then((r) => (r.ok ? r.json() : { lastPayments: [], invoiceCustomer: null }))
      .then((body: { lastPayments: LastPayment[]; invoiceCustomer: Record<string, string> | null }) => {
        if (!live) return;
        setLast(new Map(body.lastPayments.map((p) => [p.customer_id, p])));
        setOwners(body.invoiceCustomer);
      })
      .catch(() => live && setLast(new Map()));
    return () => { live = false; };
  }, [data.ar]);

  const all = useMemo(() => customerBalances(data, owners), [data, owners]);
  const counts: Record<Filter, number> = {
    owing: all.filter((r) => r.open.length).length,
    late: all.filter((r) => r.late.size).length,
    all: all.length,
  };
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((r) => (filter === "owing" ? r.open.length : filter === "late" ? r.late.size : true))
    .filter((r) => !needle || r.c.name.toLowerCase().includes(needle))
    .sort((a, b) => b.lateMain - a.lateMain || b.owesMain - a.owesMain || a.c.name.localeCompare(b.c.name));
  const money = (m: Map<string, number>) => (m.size ? [...m.entries()].map(([cur, v]) => <div key={cur} className="rec-num bl-strong">{m2(v, cur)}</div>) : <span className="rec-num bl-muted">—</span>);

  return (
    <section className="panel bl-panel" aria-label="Customers">
      <div className="rec-tools">
        <label className="rec-sr" htmlFor="blCustSearch">Search customers</label>
        <input id="blCustSearch" type="search" placeholder="Search customers" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="rec-filters" role="group" aria-label="Show">
          {(["owing", "late", "all"] as Filter[]).map((f) => (
            <button key={f} type="button" className={"chip" + (filter === f ? " on" : "")} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "owing" ? "Owing" : f === "late" ? "Late" : "All"}<span className="c">{counts[f]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="rec-scroll">
        <table className="rec-table bl-table">
          <thead>
            <tr>
              <th scope="col" style={{ width: "22%" }}>Customer</th>
              <th scope="col" style={{ width: "15%" }}>Billed</th>
              <th scope="col" style={{ width: "12%", textAlign: "right" }}>Owes</th>
              <th scope="col" style={{ width: "12%", textAlign: "right" }}>Late</th>
              <th scope="col" style={{ width: "14%" }}>Oldest unpaid</th>
              <th scope="col" style={{ width: "14%" }}>Last payment</th>
              <th scope="col" style={{ width: "11%" }}><span className="rec-sr">Statement</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map(({ c, open, owes, late, oldest }) => {
                const lp = last?.get(c.id);
                return (
                  <tr key={c.id} className="go" onClick={() => onStatement(c.id)}>
                    <td>
                      <div className="rec-a">{c.name}</div>
                      <div className="rec-b">{[c.country ? countryName("en", c.country) : null, open.length ? `${open.length} unpaid invoice${open.length === 1 ? "" : "s"}` : "nothing unpaid"].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td data-label="Billed">
                      <div className="rec-a">{BILLED[c.billing] ?? "Per trip"}</div>
                      <div className="rec-b">{Number(c.payment_days) ? `${c.payment_days} days to pay` : "on receipt"}</div>
                    </td>
                    <td data-label="Owes" style={{ textAlign: "right" }}>{money(owes)}</td>
                    <td data-label="Late" style={{ textAlign: "right" }} className={late.size ? "bl-neg" : undefined}>{money(late)}</td>
                    <td data-label="Oldest unpaid">
                      {oldest ? (
                        <>
                          <div className="rec-a">{dayLabel(oldest.issued_on)}</div>
                          <div className={"rec-b" + (oldest.days_overdue > 0 ? " bl-late" : "")}>
                            {oldest.days_overdue > 0 ? `${oldest.days_overdue} day${oldest.days_overdue === 1 ? "" : "s"} late` : `due ${dayLabel(oldest.due_on)}`}
                          </div>
                        </>
                      ) : <span className="bl-muted">—</span>}
                    </td>
                    <td data-label="Last payment">
                      {last === null ? (
                        <span className="bl-muted">…</span>
                      ) : lp ? (
                        <>
                          <div className="rec-a">{dayLabel(lp.received_on)}</div>
                          <div className="rec-b">{Object.entries(lp.amounts).map(([cur, v]) => m2(v, cur)).join(", ")}</div>
                        </>
                      ) : <span className="bl-muted">None yet</span>}
                    </td>
                    <td className="rec-act">
                      <button type="button" className="rec-edit" onClick={(e) => { e.stopPropagation(); onStatement(c.id); }}>Statement</button>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr className="bl-empty"><td colSpan={7}>{needle ? "No customer matches." : filter === "late" ? "No customer is late paying." : "No customer owes anything."}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// A customer's statement: the balance brought forward, every invoice and
// payment between two dates with a running balance (or only what's unpaid),
// and what's owed split by how late it is, as at the last date.

type StInvoice = {
  id: string;
  invoice_no: string;
  invoice_type: string;
  issued_on: string;
  due_on: string;
  total_due: number;
  currency: string;
  period_start: string | null;
  period_end: string | null;
  trips: { trip_no: string; truck: string | null }[];
};
type StPayment = { id: string; invoice_id: string; amount: number; currency: string; received_on: string; method: string | null; reference: string | null };
type StCustomer = { id: string; name: string; country: string | null; tpin: string | null; contact_email: string | null; payment_days: number };
type StData = { customer: StCustomer; invoices: StInvoice[]; payments: StPayment[] };

type Entry = { date: string; kind: "invoice" | "payment"; text: string; invoiced: number; paid: number; balance: number };
type Unpaid = { inv: StInvoice; paid: number; owed: number; late: number };

export type StatementModel = {
  customer: StCustomer;
  currency: string;
  from: string;
  to: string;
  onlyUnpaid: boolean;
  opening: number;
  entries: Entry[];
  invoicedIn: number;
  paidIn: number;
  closing: number;
  unpaid: Unpaid[];
  ages: [number, number, number, number];
};

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

function statementOf(st: StData, currency: string, from: string, to: string, onlyUnpaid: boolean, lang: PrintLang): StatementModel {
  const invs = st.invoices.filter((i) => i.currency === currency);
  const ids = new Set(invs.map((i) => i.id));
  const pays = st.payments.filter((p) => ids.has(p.invoice_id));
  const noById = new Map(invs.map((i) => [i.id, i.invoice_no]));
  const opening = cents(invs.filter((i) => i.issued_on < from).reduce((s, i) => s + i.total_due, 0) - pays.filter((p) => p.received_on < from).reduce((s, p) => s + p.amount, 0));

  const what = (i: StInvoice) => {
    const stage = i.period_start ? periodLabel(i.period_start, i.period_end ?? i.period_start, lang === "fr" ? "fr-FR" : "en-GB") : invoiceTypeLabel(lang, i.invoice_type);
    const trips = i.trips.length === 1 ? [i.trips[0].trip_no, i.trips[0].truck] : i.trips.length > 1 ? [`${i.trips.length} ${lang === "fr" ? "voyages" : "trips"}`] : [];
    return [i.invoice_no, stage, ...trips].filter(Boolean).join(" · ");
  };
  const raw: Omit<Entry, "balance">[] = [
    ...invs.filter((i) => i.issued_on >= from && i.issued_on <= to).map((i) => ({ date: i.issued_on, kind: "invoice" as const, text: what(i), invoiced: i.total_due, paid: 0 })),
    ...pays
      .filter((p) => p.received_on >= from && p.received_on <= to)
      .map((p) => ({
        date: p.received_on,
        kind: "payment" as const,
        text: [`${t(lang, "payment_word")}${p.method ? `, ${payMethodLabel(lang, p.method)}` : ""}${p.reference ? ` ${p.reference}` : ""}`, noById.get(p.invoice_id)].filter(Boolean).join(" · "),
        invoiced: 0,
        paid: p.amount,
      })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === b.kind ? 0 : a.kind === "invoice" ? -1 : 1));
  let running = opening;
  const entries = raw.map((e) => {
    running = cents(running + e.invoiced - e.paid);
    return { ...e, balance: running };
  });
  const invoicedIn = cents(raw.reduce((s, e) => s + e.invoiced, 0));
  const paidIn = cents(raw.reduce((s, e) => s + e.paid, 0));

  // What's owed as at the last date, invoice by invoice.
  const unpaid: Unpaid[] = invs
    .filter((i) => i.issued_on <= to)
    .map((inv) => {
      const paid = cents(pays.filter((p) => p.invoice_id === inv.id && p.received_on <= to).reduce((s, p) => s + p.amount, 0));
      return { inv, paid, owed: cents(inv.total_due - paid), late: daysBetween(inv.due_on, to) };
    })
    .filter((u) => u.owed > 0.004);
  const ages: [number, number, number, number] = [0, 0, 0, 0];
  for (const u of unpaid) ages[u.late <= 0 ? 0 : u.late <= 30 ? 1 : u.late <= 60 ? 2 : 3] += u.owed;

  return {
    customer: st.customer,
    currency,
    from,
    to,
    onlyUnpaid,
    opening,
    entries,
    invoicedIn,
    paidIn,
    closing: cents(opening + invoicedIn - paidIn),
    unpaid,
    ages: ages.map(cents) as [number, number, number, number],
  };
}

function firstOfMonthBefore(day: string, months: number) {
  const [y, m] = day.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 - months, 1));
  return d.toISOString().slice(0, 10);
}

export function StatementDialog({
  customer,
  onClose,
  onPrint,
}: {
  customer: Customer;
  onClose: () => void;
  onPrint: (model: StatementModel, lang: PrintLang) => void;
}) {
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const [st, setSt] = useState<StData | null>(null);
  const [loadNote, setLoadNote] = useState<string | null>(null);
  const [from, setFrom] = useState(() => firstOfMonthBefore(todayIso, 2));
  const [to, setTo] = useState(todayIso);
  const [onlyUnpaid, setOnlyUnpaid] = useState(false);
  const [lang, setLang] = useState<PrintLang>(customer.country === "CD" ? "fr" : "en");
  const [currency, setCurrency] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/billing/statement?customerId=${customer.id}`)
      .then(async (r) => {
        if (!r.ok) throw new Error();
        return r.json();
      })
      .then((body: StData) => live && setSt(body))
      .catch(() => live && setLoadNote("Couldn't load the statement. Close it and try again."));
    return () => { live = false; };
  }, [customer.id]);

  const currencies = st ? [...new Set(st.invoices.map((i) => i.currency))] : [];
  const cur = currency ?? currencies[0] ?? "USD";
  const badDates = !from || !to || from > to;
  const model = st && !badDates ? statementOf(st, cur, from, to, onlyUnpaid, lang) : null;

  return (
    <BillDialog
      kicker="Statement"
      title={model ? `${customer.name} owes ${m2(model.closing, cur)}` : customer.name}
      sub={model ? `As at ${dayLabel(to)}${model.ages[1] + model.ages[2] + model.ages[3] > 0 ? ` · ${m2(model.ages[1] + model.ages[2] + model.ages[3], cur)} of it late` : ""}` : undefined}
      onClose={onClose}
    >
      <div className="bl-split">
        <div className="bl-paper">
          {model ? (
            <div className="lh-preview bl-paper-sheet" aria-label="The statement as it prints">
              <StatementBody model={model} lang={lang} />
            </div>
          ) : (
            <div className="bl-none">{loadNote ?? (badDates ? "Pick a From date before the To date." : "Loading the statement…")}</div>
          )}
        </div>
        <div className="bl-side">
          <div className="bl-2">
            <div className="field"><label htmlFor="blStFrom">From</label><input id="blStFrom" type="date" max={to || undefined} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div className="field"><label htmlFor="blStTo">To</label><input id="blStTo" type="date" max={todayIso} value={to} onChange={(e) => setTo(e.target.value)} /></div>
          </div>
          {currencies.length > 1 ? (
            <div className="field">
              <span className="bl-label">Currency</span>
              <div className="rec-filters">
                {currencies.map((c) => <button key={c} type="button" className={"chip" + (cur === c ? " on" : "")} aria-pressed={cur === c} onClick={() => setCurrency(c)}>{c}</button>)}
              </div>
            </div>
          ) : null}
          <fieldset className="bl-radios">
            <legend className="bl-label">Show</legend>
            <label><input type="radio" name="blStShow" checked={!onlyUnpaid} onChange={() => setOnlyUnpaid(false)} /> Every invoice and payment</label>
            <label><input type="radio" name="blStShow" checked={onlyUnpaid} onChange={() => setOnlyUnpaid(true)} /> Unpaid invoices only</label>
          </fieldset>
          <div className="field">
            <span className="bl-label">Language</span>
            <div className="rec-filters">
              <button type="button" className={"chip" + (lang === "en" ? " on" : "")} aria-pressed={lang === "en"} onClick={() => setLang("en")}>English</button>
              <button type="button" className={"chip" + (lang === "fr" ? " on" : "")} aria-pressed={lang === "fr"} onClick={() => setLang("fr")}>Français</button>
            </div>
          </div>
          <button type="button" className="rec-btn main" disabled={!model} onClick={() => model && onPrint(model, lang)}>Print / PDF</button>
          <p className="hint">Built from the invoices and payments already in Safi TMS. Cancelled invoices and removed payments are left out.</p>
        </div>
      </div>
    </BillDialog>
  );
}

export function StatementSheet({ model, lang, onDone }: { model: StatementModel; lang: PrintLang; onDone: () => void }) {
  useEffect(() => {
    const handler = () => onDone();
    window.addEventListener("afterprint", handler);
    return () => window.removeEventListener("afterprint", handler);
  }, [onDone]);
  return createPortal(<div id="sheet"><StatementBody model={model} lang={lang} /></div>, document.body);
}

function StatementBody({ model: s, lang }: { model: StatementModel; lang: PrintLang }) {
  const timeZone = useCompanyTimeZone();
  const bank = splitLines(useCompany().bank_details);
  const c = s.customer;
  const money = (n: number) => m2(n, s.currency).replace(`${s.currency} `, "");
  const day = (d: string) => printDate(lang, d, false);
  const ageLabels = [t(lang, "not_yet_due"), t(lang, "late_1_30"), t(lang, "late_31_60"), t(lang, "late_60")];

  return (
    <>
      <div className="ih">
        <Letterhead />
        <div className="im">
          <div className="big">{t(lang, "statement")}</div>
          {printSpan(lang, s.from, s.to)}
          <br />
          {t(lang, "printed")} {printDate(lang, today(timeZone))}
        </div>
      </div>
      <div className="parties">
        <div>
          <h4>{t(lang, "account_of")}</h4>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{c.name}</div>
          <div style={{ fontSize: 12, color: "#333" }}>
            {[countryName(lang, c.country), Number(c.payment_days) ? `${c.payment_days} ${t(lang, "days_to_pay")}` : t(lang, "on_receipt")].filter(Boolean).join(" · ")}
            {c.tpin ? <><br />TPIN {c.tpin}</> : null}
            {c.contact_email ? <><br />{c.contact_email}</> : null}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <h4>{t(lang, "balance_due")}</h4>
          <div className="st-due">{m2(s.closing, s.currency)}</div>
        </div>
      </div>

      {s.onlyUnpaid ? (
        <table className="st-table">
          <thead>
            <tr>
              <th style={{ width: "40%" }}>{t(lang, "invoice")}</th>
              <th style={{ width: "12%" }}>{t(lang, "issued_col")}</th>
              <th style={{ width: "12%" }}>{t(lang, "due")}</th>
              <th className="num" style={{ width: "12%" }}>{t(lang, "amount")}</th>
              <th className="num" style={{ width: "12%" }}>{t(lang, "paid_col")}</th>
              <th className="num" style={{ width: "12%" }}>{t(lang, "balance")}</th>
            </tr>
          </thead>
          <tbody>
            {s.unpaid.length ? (
              s.unpaid.map((u) => (
                <tr key={u.inv.id}>
                  <td>
                    {u.inv.invoice_no}
                    <div className="inv-sub">
                      {[u.inv.period_start ? periodLabel(u.inv.period_start, u.inv.period_end ?? u.inv.period_start, lang === "fr" ? "fr-FR" : "en-GB") : invoiceTypeLabel(lang, u.inv.invoice_type), ...u.inv.trips.map((x) => [x.trip_no, x.truck].filter(Boolean).join(" "))].join(" · ")}
                    </div>
                  </td>
                  <td>{day(u.inv.issued_on)}</td>
                  <td>{day(u.inv.due_on)}{u.late > 0 ? <div className="inv-sub st-late">+{u.late} {lang === "fr" ? "j" : "d"}</div> : null}</td>
                  <td className="num">{money(u.inv.total_due)}</td>
                  <td className="num">{u.paid ? money(u.paid) : "—"}</td>
                  <td className="num">{money(u.owed)}</td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={6}>{t(lang, "nothing_unpaid")}</td></tr>
            )}
          </tbody>
        </table>
      ) : (
        <table className="st-table">
          <thead>
            <tr>
              <th style={{ width: "11%" }}>{t(lang, "date")}</th>
              <th style={{ width: "50%" }}>{t(lang, "details")}</th>
              <th className="num" style={{ width: "13%" }}>{t(lang, "invoiced_col")}</th>
              <th className="num" style={{ width: "13%" }}>{t(lang, "paid_col")}</th>
              <th className="num" style={{ width: "13%" }}>{t(lang, "balance")}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="st-strong">
              <td>{day(s.from)}</td>
              <td>{t(lang, "balance_brought_forward")}</td>
              <td className="num" />
              <td className="num" />
              <td className="num">{money(s.opening)}</td>
            </tr>
            {s.entries.map((e, idx) => (
              <tr key={idx}>
                <td>{day(e.date)}</td>
                <td>{e.text}</td>
                <td className="num">{e.invoiced ? money(e.invoiced) : ""}</td>
                <td className="num">{e.paid ? money(e.paid) : ""}</td>
                <td className="num">{money(e.balance)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="st-strong">
              <td>{day(s.to)}</td>
              <td>{t(lang, "balance_due")}, {s.currency}</td>
              <td className="num">{money(s.invoicedIn)}</td>
              <td className="num">{money(s.paidIn)}</td>
              <td className="num">{money(s.closing)}</td>
            </tr>
          </tfoot>
        </table>
      )}

      <div className="st-ages">
        {s.ages.map((v, idx) => (
          <div key={idx}><span>{ageLabels[idx]}</span><b>{money(v)}</b></div>
        ))}
        <div className="st-total"><span>{t(lang, "total_due")}</span><b>{m2(s.ages.reduce((a, b) => a + b, 0), s.currency)}</b></div>
      </div>

      <div className="terms">
        <b>{t(lang, "unpaid_invoices")}</b>
        <br />
        {s.unpaid.length ? s.unpaid.map((u) => u.inv.invoice_no).join(", ") : t(lang, "nothing_unpaid")}
        {bank.length ? (
          <>
            <br /><br />
            <b>{t(lang, "remit_to")}</b><br />{bank.map((line, idx) => <span key={idx}>{line}<br /></span>)}
          </>
        ) : null}
      </div>
    </>
  );
}
