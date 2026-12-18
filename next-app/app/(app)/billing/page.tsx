"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { PageLoading } from "@/lib/components/Loading";
import { PageBand } from "@/lib/components/PageBand";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { m0 } from "@/lib/format";
import { billingWork } from "@/lib/billing/work";
import type { PrintLang } from "@/lib/print/translations";
import { customerBalances, CustomersTab, StatementDialog, StatementSheet, type StatementModel } from "./customers";
import { PrintSheet, type InvoiceDetail } from "./document";
import { InvoiceDialog, InvoicesTab } from "./invoices";
import { AgreeDialog, RaiseDialog, ToInvoiceTab } from "./to-invoice";

// Mirrors lib/auth/permissions.ts's CAN_MANAGE_BILLING -- UI convenience
// only (hides actions a role can't use), the route handlers are the real check.
const CAN_MANAGE_BILLING = ["owner", "admin", "finance"];
// lib/auth/permissions.ts's CAN_RECORD_CHARGES: the customer's OK for extra charges.
const CAN_RECORD_CHARGES = ["owner", "admin", "ops", "finance"];

type Tab = "to" | "invoices" | "customers";

type Printing = { kind: "invoice"; detail: InvoiceDetail; lang: PrintLang } | { kind: "statement"; model: StatementModel; lang: PrintLang };

// Billing: To invoice (what can be raised, what waits on a POD, what's
// coming), Invoices (every invoice, by how late) and Customers (who owes
// what, and their statements). Raising, an invoice and a statement each
// open in a pop-up.
export default function BillingPage() {
  const searchParams = useSearchParams();
  // The company's data, shared with every page (lib/components/Bootstrap.tsx).
  const boot = useBootstrap();
  const { data } = boot;
  const loadError = bootstrapProblem(boot);
  const timeZone = useCompanyTimeZone();
  const [tab, setTab] = useState<Tab>(() => {
    const t = searchParams.get("tab");
    return t === "invoices" || t === "customers" ? t : "to";
  });
  const [raiseKeys, setRaiseKeys] = useState<string[] | null>(null);
  const [openInvoice, setOpenInvoice] = useState<string | null>(null);
  const [statementFor, setStatementFor] = useState<string | null>(null);
  const [agreeFor, setAgreeFor] = useState<string | null>(null);
  const [justRaised, setJustRaised] = useState<string[]>([]);
  const [printing, setPrinting] = useState<Printing | null>(null);

  const work = useMemo(() => (data ? billingWork(data, timeZone) : null), [data, timeZone]);

  // A link to one trip (?trip=, from the Board and the Overview) opens what
  // can be raised for it; one to a customer billed by period (?customer=)
  // opens their period; one to an invoice (?invoice=) opens it. Once.
  const linked = useRef(false);
  useEffect(() => {
    if (!data || !work || linked.current) return;
    linked.current = true;
    const trip = searchParams.get("trip");
    const customer = searchParams.get("customer");
    const invoice = searchParams.get("invoice");
    /* eslint-disable react-hooks/set-state-in-effect -- opening what the link points at, once its data is in */
    if (invoice && data.ar.some((i) => i.id === invoice)) {
      setTab("invoices");
      setOpenInvoice(invoice);
    } else if (trip && work.ready.some((r) => r.raiseKey === `t:${trip}`)) {
      setTab("to");
      setRaiseKeys([`t:${trip}`]);
    } else if (customer) {
      const key = work.ready.find((r) => r.raiseKey === `p:${customer}`)?.raiseKey ?? work.coming.find((r) => r.raiseKey === `pc:${customer}`)?.raiseKey;
      if (key) {
        setTab("to");
        setRaiseKeys([key]);
      }
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [data, work, searchParams]);

  useEffect(() => {
    if (printing) window.print();
  }, [printing]);

  if (!data || !work) return <PageLoading kicker="Billing" figs={4} />;

  const canWrite = CAN_MANAGE_BILLING.includes(data.role);
  const unpaid = data.ar.filter((i) => i.status !== "cancelled" && Number(i.outstanding) > 0);
  const overdue = unpaid.filter((i) => i.days_overdue > 0);
  const totalOut = unpaid.reduce((s, i) => s + Number(i.outstanding), 0);
  const totalOver = overdue.reduce((s, i) => s + Number(i.outstanding), 0);
  const balances = customerBalances(data);
  const lateCustomers = balances.filter((b) => b.late.size).sort((a, b) => b.lateMain - a.lateMain);
  const topOwing = balances.slice().sort((a, b) => b.owesMain - a.owesMain)[0];
  const readyTrips = work.ready.filter((r) => !r.periodic).length;
  const readyPeriods = work.ready.length - readyTrips;
  const s = (n: number) => (n === 1 ? "" : "s");

  const band =
    tab === "to"
      ? {
          title: work.readyAmount > 0 ? `${m0(work.readyAmount)} ready to invoice` : "Nothing ready to invoice",
          sub: [
            work.ready.length ? `${readyTrips ? `${readyTrips} trip${s(readyTrips)}` : ""}${readyTrips && readyPeriods ? " and " : ""}${readyPeriods ? `${readyPeriods} monthly or bi-weekly invoice${s(readyPeriods)}` : ""} ready` : null,
            work.waiting.length ? `${work.waiting.length} delivered trip${s(work.waiting.length)} waiting on ${work.waiting.length === 1 ? "its POD" : "their PODs"}` : null,
            work.approval.length ? `extra charges on ${work.approval.length} trip${s(work.approval.length)} waiting for the customer's OK` : null,
            `${unpaid.length} invoice${s(unpaid.length)} unpaid${overdue.length ? `, ${overdue.length} overdue` : ""}`,
          ].filter(Boolean).join(" · "),
        }
      : tab === "invoices"
        ? {
            title: unpaid.length ? `${m0(totalOut)} unpaid${overdue.length ? ` · ${m0(totalOver)} overdue` : ""}` : "Every invoice is paid",
            sub: `${unpaid.length} invoice${s(unpaid.length)} unpaid${overdue.length ? `, ${overdue.length} past ${overdue.length === 1 ? "its" : "their"} due date` : ""} · ${data.ar.length} in all`,
          }
        : {
            title: lateCustomers.length ? `${lateCustomers.length} customer${s(lateCustomers.length)} ${lateCustomers.length === 1 ? "is" : "are"} late paying` : "No customer is late paying",
            sub: topOwing && topOwing.owesMain > 0
              ? `${topOwing.c.name} owes the most: ${[...topOwing.owes.entries()].map(([c, v]) => m0(v, c)).join(", ")}${topOwing.late.size ? `, of which ${[...topOwing.late.entries()].map(([c, v]) => m0(v, c)).join(", ")} is late` : ""}`
              : "Nobody owes anything right now.",
          };

  async function refresh() {
    await boot.refresh();
  }

  return (
    <>
      {loadError ? <div className="note bad">{loadError}</div> : null}
      <PageBand
        kicker="Billing"
        title={band.title}
        sub={band.sub}
        figs={
          tab === "to"
            ? [
                { key: "raise", k: "Ready to raise", v: m0(work.readyAmount), tone: work.readyAmount > 0 ? "pos" : undefined, n: `${work.ready.length} to raise` },
                { key: "pod", k: "Waiting on POD", v: m0(work.waitingAmount), tone: work.waiting.length ? "warn" : undefined, n: `${work.waiting.length} delivered trip${s(work.waiting.length)}` },
                { key: "out", k: "Outstanding", v: m0(totalOut), n: `${unpaid.length} unpaid`, onClick: () => setTab("invoices") },
                { key: "over", k: "Overdue", v: m0(totalOver), tone: overdue.length ? "bad" : undefined, n: overdue.length ? `${overdue.length} past due` : "nothing past due", onClick: () => setTab("invoices") },
              ]
            : undefined
        }
        tabs={[
          { key: "to", label: "To invoice", count: work.ready.length },
          { key: "invoices", label: "Invoices", count: unpaid.length },
          { key: "customers", label: "Customers", count: lateCustomers.length || undefined },
        ]}
        tab={tab}
        onTab={(k) => setTab(k as Tab)}
      />

      {tab === "to" ? (
        <ToInvoiceTab work={work} canWrite={canWrite} canAgree={CAN_RECORD_CHARGES.includes(data.role)} onRaise={setRaiseKeys} onAgree={setAgreeFor} />
      ) : tab === "invoices" ? (
        <InvoicesTab data={data} justRaised={justRaised} onDismissRaised={() => setJustRaised([])} onOpen={setOpenInvoice} />
      ) : (
        <CustomersTab data={data} onStatement={setStatementFor} />
      )}

      {raiseKeys ? (
        <RaiseDialog
          key={raiseKeys.join(",")}
          keys={raiseKeys}
          data={data}
          periodic={work.periodic}
          onClose={() => setRaiseKeys(null)}
          onRefresh={refresh}
          onRaised={async (ids) => {
            await refresh();
            setRaiseKeys(null);
            setJustRaised(ids);
            setTab("invoices");
            setOpenInvoice(ids[0] ?? null);
          }}
        />
      ) : null}
      {agreeFor ? <AgreeDialog key={agreeFor} tripId={agreeFor} data={data} onClose={() => setAgreeFor(null)} onChanged={refresh} /> : null}
      {openInvoice ? (
        <InvoiceDialog
          key={openInvoice}
          invoiceId={openInvoice}
          data={data}
          canWrite={canWrite}
          onClose={() => setOpenInvoice(null)}
          onChanged={refresh}
          onPrint={(detail, lang) => setPrinting({ kind: "invoice", detail, lang })}
        />
      ) : null}
      {statementFor && data.customers.some((c) => c.id === statementFor) ? (
        <StatementDialog
          key={statementFor}
          customer={data.customers.find((c) => c.id === statementFor)!}
          onClose={() => setStatementFor(null)}
          onPrint={(model, lang) => setPrinting({ kind: "statement", model, lang })}
        />
      ) : null}

      {printing?.kind === "invoice" ? <PrintSheet detail={printing.detail} lang={printing.lang} onDone={() => setPrinting(null)} /> : null}
      {printing?.kind === "statement" ? <StatementSheet model={printing.model} lang={printing.lang} onDone={() => setPrinting(null)} /> : null}
    </>
  );
}
