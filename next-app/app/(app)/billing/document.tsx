"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { dayIn, m2, today, truckName } from "@/lib/format";
import { splitLines } from "@/lib/company";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { countryName, printDate, t, invoiceTypeLabel, type PrintLang } from "@/lib/print/translations";
import { periodLabel } from "@/lib/billing/periodic";
import type { InvoiceHistoryEvent } from "@/lib/types";

// A printed invoice (window.print()) and the same invoice on screen in
// Billing's pop-ups. GET /api/invoices/[id] returns an InvoiceDetail; the
// Raise pop-up builds one from the data before the invoice exists.

// A line's trip (an invoice for several trips prints them as a table).
export type LineTrip = {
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
  // The customer's own reference for the job (their PO, booking or BL).
  customer_ref?: string | null;
  actual_load_date: string | null;
  actual_delivery_at: string | null;
  revenue_usd: number;
  invoiced_before: number;
  // every stage invoiced for the trip (per-trip invoices only)
  account: TripStage[];
};

export type TripStage = {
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

export type InvoiceDetail = {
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
  // An extra charge's line (detention, demurrage...) has no trip_id: its
  // charge_id, and the trip the charge is for in charge_trip_id.
  lines: { trip_id: string | null; charge_id?: string | null; charge_trip_id?: string | null; description: string; quantity: number; unit_price: number; line_total: number }[];
  trips: Record<string, LineTrip>;
  payments: { id: string; amount: number; currency: string; received_on: string; method: string | null; reference: string | null; cash_account_id: string | null }[];
  removedPayments: { payment: string | null; reason: string | null; by: string; at: string }[];
  // What happened to it, oldest first (left out of a preview before raising).
  history?: InvoiceHistoryEvent[];
};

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
      [t(lang, "your_ref"), trip.customer_ref ?? ""],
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

// The printout, for window.print(): the invoice in #sheet, which is all
// that prints. onDone runs once the print dialog closes.
export function PrintSheet({ detail, lang, onDone }: { detail: InvoiceDetail; lang: PrintLang; onDone: () => void }) {
  useEffect(() => {
    const handler = () => onDone();
    window.addEventListener("afterprint", handler);
    return () => window.removeEventListener("afterprint", handler);
  }, [onDone]);
  return createPortal(<div id="sheet"><InvoiceBody detail={detail} lang={lang} /></div>, document.body);
}

// The invoice on screen, on white paper, exactly as it prints: Billing's
// pop-ups show it before raising and when an invoice is opened.
export function InvoicePreview({ detail, lang }: { detail: InvoiceDetail; lang: PrintLang }) {
  return (
    <div className="lh-preview bl-paper-sheet" aria-label="The invoice as it prints">
      <InvoiceBody detail={detail} lang={lang} />
    </div>
  );
}

// Everything on the invoice: letterhead, customer, the trip (or the
// period's trips), the amounts, the trip's account and the terms.
function InvoiceBody({ detail, lang }: { detail: InvoiceDetail; lang: PrintLang }) {
  const bank = splitLines(useCompany().bank_details);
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

  return (
    <>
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
        ? [...new Set(lines.map((l) => l.trip_id ?? l.charge_trip_id).filter((x): x is string => !!x))].map((id) =>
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
              // An extra charge: its trip, then what it's for, across the
              // middle columns.
              if (l.charge_id) {
                const ct = l.charge_trip_id ? trips[l.charge_trip_id] : undefined;
                const ctTruck = truckName(ct?.horse_reg, ct?.fleet_no);
                return (
                  <tr key={idx} className="inv-extra">
                    <td>
                      <b className="keep">{ct?.trip_no ?? ""}</b>
                      <div className="inv-sub">{t(lang, "extra_charge")}</div>
                    </td>
                    <td colSpan={withEarlier ? 4 : 2}>
                      {ct ? l.description.replace(`${ct.trip_no} — `, "") : l.description}
                      {Number(l.quantity) !== 1 ? <div className="inv-sub">{Number(l.quantity)} × {m2(l.unit_price, inv.currency)}</div> : null}
                      {ctTruck ? <div className="inv-sub">{ctTruck}</div> : null}
                    </td>
                    <td className="num">{m2(l.line_total, inv.currency)}</td>
                  </tr>
                );
              }
              const tr = l.trip_id ? trips[l.trip_id] : undefined;
              const cargo = [tr?.customer_ref ? `${t(lang, "your_ref")} ${tr.customer_ref}` : null, tr?.commodity, tr?.container_no ? `${t(lang, "container")} ${tr.container_no}` : null].filter(Boolean).join(" · ");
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
      {/* How to pay beside what's due, so a per-trip invoice with its
          trip's account below still fits on one page. */}
      <div className="inv-foot">
        <div className="terms">
          <div><b>{t(lang, "payment_terms")}</b><br />{c?.payment_terms || defaultTerms}</div>
          {/* Left off until the company's bank details are entered (Admin -> Company). */}
          {bank.length ? (
            <div className="remit"><b>{t(lang, "remit_to")}</b><br />{bank.map((line, idx) => <span key={idx}>{line}<br /></span>)}</div>
          ) : null}
        </div>
        <div className="totals">
          <div><span>{t(lang, "subtotal")}</span><span>{m2(inv.subtotal, inv.currency)}</span></div>
          {rec > 0 ? <div><span>{t(lang, "received_to_date")}</span><span>− {m2(rec, inv.currency)}</span></div> : null}
          <div className="due"><span>{t(lang, "amount_due")}</span><span>{m2(Number(inv.total_due) - rec, inv.currency)}</span></div>
        </div>
      </div>
      {/* The trip's freight account -- not under an invoice of extra charges. */}
      {!monthly && inv.invoice_type !== "extra_charges"
        ? [...new Set(lines.map((l) => l.trip_id).filter((x): x is string => !!x))].map((id) =>
            trips[id] ? <TripAccount key={id} trip={trips[id]} currency={inv.currency} lang={lang} printDay={printDay} /> : null,
          )
        : null}
    </>
  );
}
