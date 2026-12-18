"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { m2, num, today } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { CHARGE_KINDS, CHARGE_LABEL, kindForCost } from "@/lib/billing/charges";
import { catLabel } from "@/lib/print/translations";
import type { BoardTrip, ChargeKind, TripCharge, TripCost } from "@/lib/types";

// Cost docket -> Extra charges: costs and detention not in the agreed
// freight, passed back to the customer. Each waits for the customer's OK,
// then Billing invoices it (an Extra charges invoice for the trip, or on a
// monthly / bi-weekly customer's period invoice).

type Draft = {
  kind: ChargeKind;
  description: string;
  quantity: string;
  unitPrice: string;
  currency: string;
  incurredOn: string;
  place: string;
  costId: string;
  agreed: boolean;
  agreedRef: string;
};

const sum = (cs: TripCharge[]) => cs.reduce((m, c) => m.set(c.currency, (m.get(c.currency) ?? 0) + Number(c.amount)), new Map<string, number>());
const money = (m: Map<string, number>) => [...m.entries()].map(([c, v]) => m2(v, c)).join(" + ");

export function ChargesTab({
  trip,
  charges,
  costs,
  currencies,
  canWrite,
  onChanged,
}: {
  trip: BoardTrip | null;
  charges: TripCharge[];
  costs: TripCost[];
  currencies: string[];
  canWrite: boolean;
  onChanged: () => Promise<void>;
}) {
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const blank = (): Draft => ({ kind: "detention", description: "", quantity: "1", unitPrice: "", currency: currencies[0] ?? "USD", incurredOn: todayIso, place: "", costId: "", agreed: false, agreedRef: "" });
  const [draft, setDraft] = useState<Draft>(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [agreeing, setAgreeing] = useState<string | null>(null);
  const [agreeRef, setAgreeRef] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  if (!trip) return <div className="empty">Pick a trip.</div>;

  const waiting = charges.filter((c) => !c.agreed_at && !c.invoice_id);
  const agreed = charges.filter((c) => c.agreed_at && !c.invoice_id);
  const invoiced = charges.filter((c) => c.invoice_id);
  const passed = new Set(charges.map((c) => c.cost_id).filter(Boolean));
  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const qty = parseFloat(draft.quantity) || 0;
  const rate = parseFloat(draft.unitPrice) || 0;

  async function send(url: string, method: string, body?: unknown) {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNote(json.error || res.statusText);
        return false;
      }
      await onChanged();
      return true;
    } finally {
      setBusy(false);
    }
  }

  // A cost passed on: what it was, at what it cost (change the rate to add a margin).
  function fromCost(id: string) {
    const c = costs.find((x) => x.id === id);
    if (!c) return set({ costId: "" });
    set({
      costId: id,
      kind: kindForCost(c.category),
      description: c.description ?? catLabel("en", c.category),
      quantity: "1",
      unitPrice: String(c.amount),
      currency: c.currency,
      incurredOn: c.incurred_on,
      place: c.location ?? "",
    });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (qty <= 0) return setNote("The quantity must be more than zero.");
    if (rate <= 0) return setNote("Enter the rate, more than zero.");
    const body = {
      tripId: trip!.trip_id,
      kind: draft.kind,
      description: draft.description,
      quantity: qty,
      unitPrice: rate,
      currency: draft.currency,
      incurredOn: draft.incurredOn || null,
      place: draft.place,
      costId: draft.costId || null,
      ...(editing ? {} : { agreed: draft.agreed, agreedRef: draft.agreedRef }),
    };
    const ok = editing ? await send(`/api/trip-charges/${editing}`, "PATCH", body) : await send("/api/trip-charges", "POST", body);
    if (ok) {
      toast.success(editing ? "Extra charge saved" : draft.agreed ? "Extra charge recorded, agreed" : "Extra charge recorded: waiting for the customer's OK");
      setEditing(null);
      setDraft(blank());
    }
  }

  function edit(c: TripCharge) {
    setEditing(c.id);
    setNote(null);
    setDraft({
      kind: c.kind,
      description: c.description ?? "",
      quantity: String(Number(c.quantity)),
      unitPrice: String(Number(c.unit_price)),
      currency: c.currency,
      incurredOn: c.incurred_on ?? "",
      place: c.place ?? "",
      costId: c.cost_id ?? "",
      agreed: !!c.agreed_at,
      agreedRef: c.agreed_ref ?? "",
    });
  }

  async function agree(c: TripCharge) {
    if (await send(`/api/trip-charges/${c.id}`, "PATCH", { agreed: true, agreedRef: agreeRef })) {
      toast.success("Marked agreed: Billing can invoice it");
      setAgreeing(null);
      setAgreeRef("");
    }
  }

  const row = (c: TripCharge) => {
    const cost = c.cost_id ? costs.find((x) => x.id === c.cost_id) : null;
    return (
      <li key={c.id} className="xc-row">
        <div className="xc-main">
          <div className="xc-what">
            <b>{CHARGE_LABEL[c.kind]}</b>
            {c.description ? <span>: {c.description}</span> : null}
          </div>
          <div className="rec-b">
            {[
              Number(c.quantity) !== 1 ? `${num(c.quantity)} × ${m2(c.unit_price, c.currency)}` : null,
              c.place,
              c.incurred_on ? dayLabel(c.incurred_on) : null,
              cost ? `passes on the ${catLabel("en", cost.category).toLowerCase()} cost of ${m2(cost.amount, cost.currency)}` : null,
            ].filter(Boolean).join(" · ")}
          </div>
          <div className="xc-state">
            {c.invoice_id ? (
              <span className="pill good">On invoice {c.invoice_no ?? ""}</span>
            ) : c.agreed_at ? (
              <span className="pill bl-blue">Agreed{c.agreed_ref ? `: ${c.agreed_ref}` : ""}</span>
            ) : (
              <span className="pill warn">Waiting for the customer&apos;s OK</span>
            )}
            {c.agreed_at && c.agreed_by_email ? <span className="rec-b">recorded by {c.agreed_by_email}, {dayLabel(c.agreed_at.slice(0, 10))}</span> : null}
          </div>
          {agreeing === c.id ? (
            <div className="xc-agree">
              <label htmlFor={`xcRef-${c.id}`}>Their OK (optional reference)</label>
              <input id={`xcRef-${c.id}`} type="text" placeholder="e.g. email from their logistics manager, 18 Dec" value={agreeRef} onChange={(e) => setAgreeRef(e.target.value)} />
              <div className="xc-acts">
                <button type="button" className="act go" disabled={busy} onClick={() => agree(c)}>Mark agreed</button>
                <button type="button" className="act" disabled={busy} onClick={() => setAgreeing(null)}>Not yet</button>
              </div>
            </div>
          ) : null}
        </div>
        <div className="xc-side">
          <div className="xc-amt">{m2(c.amount, c.currency)}</div>
          {canWrite && !c.invoice_id ? (
            <div className="xc-acts">
              {!c.agreed_at ? (
                <button type="button" className="act sm go" disabled={busy} onClick={() => { setAgreeing(c.id); setAgreeRef(""); }}>Customer agreed</button>
              ) : (
                <button type="button" className="act sm" disabled={busy} onClick={() => send(`/api/trip-charges/${c.id}`, "PATCH", { agreed: false })}>Take back OK</button>
              )}
              <button type="button" className="act sm" disabled={busy} onClick={() => edit(c)}>Edit</button>
              {removing === c.id ? (
                <>
                  <button type="button" className="act sm bad" disabled={busy} onClick={async () => { if (await send(`/api/trip-charges/${c.id}`, "DELETE")) setRemoving(null); }}>Yes, remove</button>
                  <button type="button" className="act sm" disabled={busy} onClick={() => setRemoving(null)}>Keep</button>
                </>
              ) : (
                <button type="button" className="act sm bad" disabled={busy} onClick={() => setRemoving(c.id)}>Remove</button>
              )}
            </div>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <div className="xc">
      <div className="xc-sum">
        <div><span className="k">Waiting for OK</span><span className="v warn">{waiting.length ? money(sum(waiting)) : "—"}</span></div>
        <div><span className="k">Agreed, to invoice</span><span className="v">{agreed.length ? money(sum(agreed)) : "—"}</span></div>
        <div><span className="k">Invoiced</span><span className="v pos">{invoiced.length ? money(sum(invoiced)) : "—"}</span></div>
      </div>
      <p className="hint xc-hint">
        Costs and detention that aren&apos;t in the agreed freight, passed back to {trip.customer}. Each waits for their OK; once agreed, Billing invoices it.
      </p>
      {charges.length ? <ul className="xc-list">{[...waiting, ...agreed, ...invoiced].map(row)}</ul> : <div className="empty">No extra charges on this trip.</div>}

      {canWrite ? (
        <form className="xc-form" onSubmit={save}>
          <h3>{editing ? "Change the extra charge" : "Add an extra charge"}</h3>
          {note ? <div className="note bad">{note}</div> : null}
          {!editing && costs.length ? (
            <div className="field">
              <label htmlFor="xcCost">Pass on a cost (optional)</label>
              <select id="xcCost" value={draft.costId} onChange={(e) => fromCost(e.target.value)}>
                <option value="">None: a charge of its own, like detention</option>
                {costs.map((c) => (
                  <option key={c.id} value={c.id} disabled={passed.has(c.id)}>
                    {catLabel("en", c.category)} · {m2(c.amount, c.currency)} · {dayLabel(c.incurred_on)}{c.description ? ` · ${c.description}` : ""}{passed.has(c.id) ? " (already passed on)" : ""}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="row">
            <div className="field">
              <label htmlFor="xcKind">For</label>
              <select id="xcKind" value={draft.kind} onChange={(e) => set({ kind: e.target.value as ChargeKind })}>
                {CHARGE_KINDS.map((k) => <option key={k} value={k}>{CHARGE_LABEL[k]}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="xcDate">Date</label>
              <input id="xcDate" type="date" max={todayIso} value={draft.incurredOn} onChange={(e) => set({ incurredOn: e.target.value })} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="xcDesc">What it was</label>
            <input id="xcDesc" type="text" placeholder="e.g. 3 days waiting to offload" value={draft.description} onChange={(e) => set({ description: e.target.value })} />
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="xcQty">Quantity</label>
              <input id="xcQty" type="number" min="0" step="any" value={draft.quantity} onChange={(e) => set({ quantity: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="xcRate">Rate</label>
              <input id="xcRate" type="number" min="0" step="0.01" placeholder="e.g. 150" value={draft.unitPrice} onChange={(e) => set({ unitPrice: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="xcCur">Currency</label>
              <select id="xcCur" value={draft.currency} onChange={(e) => set({ currency: e.target.value })}>
                {[...new Set([draft.currency, ...currencies])].map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="xcPlace">Where (optional)</label>
            <input id="xcPlace" type="text" placeholder="e.g. Kasumbalesa" value={draft.place} onChange={(e) => set({ place: e.target.value })} />
          </div>
          {!editing ? (
            <>
              <label className="xc-check">
                <input type="checkbox" checked={draft.agreed} onChange={(e) => set({ agreed: e.target.checked })} />
                The customer has already agreed to it
              </label>
              {draft.agreed ? (
                <div className="field">
                  <label htmlFor="xcAgreeRef">Their OK (optional reference)</label>
                  <input id="xcAgreeRef" type="text" placeholder="e.g. PO 4471, or email of 18 Dec" value={draft.agreedRef} onChange={(e) => set({ agreedRef: e.target.value })} />
                </div>
              ) : null}
            </>
          ) : null}
          <div className="xc-acts">
            <button type="submit" className="primary" disabled={busy}>
              {busy ? "Saving…" : `${editing ? "Save" : "Add"} · ${m2(Math.round(qty * rate * 100) / 100, draft.currency)}`}
            </button>
            {editing ? <button type="button" className="ghost" onClick={() => { setEditing(null); setDraft(blank()); setNote(null); }}>Cancel</button> : null}
          </div>
        </form>
      ) : null}
    </div>
  );
}
