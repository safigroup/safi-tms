"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { lab, m0, m2, today } from "@/lib/format";
import { CashAccountField, useCashAccountChoice } from "@/lib/components/CashAccountField";
import { LoadingRows } from "@/lib/components/Loading";
import { costsByLeg } from "@/lib/trips/legs";
import { alreadyRecorded, costKey, daysBetween, shiftedDate, type Usual } from "@/lib/trips/recall";
import type { BoardTrip, FxRate, TripCost, TripEvent } from "@/lib/types";

// The Cost docket's "From past trips": an earlier trip's costs on the same
// road (same route, same border crossing) recalled onto this one, grouped
// by stretch of road. Each is ticked to add, and can be changed first --
// amount, currency, date, place, description, who paid, litres. Dates move
// to the same day of this trip's journey (never past today); costs this
// trip already has are flagged and left unticked; what each usually comes
// to on this road is shown beside it. Added together as real costs, with
// today's rate, as if typed in one by one (POST /api/trip-costs/batch).

type Source = { trip_id: string; trip_no: string; actual_load_date: string; status: string; fleet_no: string | null; costs: number; cost_usd: number };
type Recall = {
  sources: Source[];
  source: { trip: BoardTrip; costs: TripCost[]; events: TripEvent[] } | null;
  usual: Record<string, Usual>;
};
type Draft = {
  on: boolean;
  open: boolean;
  amount: string;
  currency: string;
  date: string;
  capped: boolean;
  location: string;
  description: string;
  paidBy: string;
  liters: string;
  price: string;
  emptyReturn: boolean;
  // this trip's cost it would repeat, if any
  dup: TripCost | null;
};

const PAYERS: [string, string][] = [["driver_float", "Driver float"], ["office", "Office"], ["agent", "Agent"], ["card", "Card"]];
const IN_CASHBOOK = new Set(["office", "agent", "card"]);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
// Large amounts in whole units (TZS 1,805,775), small ones to the cent.
const amt = (n: number, cur = "") => (Math.abs(n) >= 1000 ? m0(n, cur) : m2(n, cur)).trim();
const shortDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
};

function draftsFor(r: Recall, targetLoad: string | null, existing: TripCost[], todayIso: string): Record<string, Draft> {
  if (!r.source) return {};
  const src = r.source;
  const dups = alreadyRecorded(src.costs, existing);
  const out: Record<string, Draft> = {};
  src.costs.forEach((c, i) => {
    const when = shiftedDate(c.incurred_on, src.trip.actual_load_date, targetLoad, todayIso);
    const fuel = c.liters && c.price_per_liter;
    out[c.id] = {
      on: !dups[i],
      open: false,
      amount: String(c.amount),
      currency: c.currency,
      date: when.date,
      capped: when.capped,
      location: c.location ?? "",
      description: c.description ?? "",
      paidBy: c.paid_by ?? "driver_float",
      liters: fuel ? String(c.liters) : "",
      price: fuel ? String(c.price_per_liter) : "",
      emptyReturn: c.is_empty_return,
      dup: dups[i],
    };
  });
  return out;
}

// A draft's amount: litres x price when both are given, else as typed.
function amountOf(d: Draft) {
  const l = num(d.liters);
  const p = num(d.price);
  return l > 0 && p > 0 ? Math.round(l * p * 100) / 100 : num(d.amount);
}

export function RecallPanel({ trip, existing, fx, curOpts, timeZone, onSaved }: {
  trip: BoardTrip;
  existing: TripCost[];
  fx: FxRate[];
  curOpts: string[];
  timeZone: string;
  onSaved: () => Promise<void>;
}) {
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; recall: Recall | null; error: string | null } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [accounts, setAccounts] = useState<Record<string, string | null>>({});
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const todayIso = today(timeZone);
  const key = `${trip.trip_id}|${sourceId ?? ""}`;

  useEffect(() => {
    let live = true;
    fetch(`/api/trips/${trip.trip_id}/recall${sourceId ? `?source=${sourceId}` : ""}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (live) setLoaded({ key, recall: res.ok ? body : null, error: res.ok ? null : body.error || res.statusText });
      })
      .catch(() => { if (live) setLoaded({ key, recall: null, error: "Couldn't load the earlier trips. Check the connection and try again." }); });
    return () => { live = false; };
  }, [key, trip.trip_id, sourceId]);

  const recall = loaded?.key === key ? loaded.recall : null;
  // Fresh drafts for each trip recalled, and again once costs are added
  // here (they're then this trip's own, flagged and unticked) -- not each
  // time the shared data refreshes, which would undo what's been typed.
  const targetLoad = trip.actual_load_date;
  useEffect(() => {
    if (!recall) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the drafts follow the trip recalled and this trip's costs
    setDrafts(draftsFor(recall, targetLoad, existing, todayIso));
    setNote(null);
  }, [recall, targetLoad, existing, todayIso]);

  const rate = useMemo(() => {
    const latest = new Map<string, number>([["USD", 1]]);
    for (const r of [...fx].sort((a, b) => b.effective_on.localeCompare(a.effective_on))) if (!latest.has(r.currency)) latest.set(r.currency, Number(r.rate_to_usd));
    return latest;
  }, [fx]);

  if (!loaded || loaded.key !== key) return <LoadingRows rows={5} />;
  if (loaded.error) return <div className="panel-body"><div className="note bad" style={{ marginBottom: 0 }}>{loaded.error}</div></div>;
  if (!recall?.source) {
    const via = (trip.borders ?? []).length ? ` via ${(trip.borders ?? []).join(", ")}` : "";
    return <div className="empty">No earlier trip on {trip.route}{via} has costs to recall yet.</div>;
  }

  const src = recall.source;
  const groups = costsByLeg(src.trip, src.costs, src.events, timeZone);
  const chosen = src.costs.filter((c) => drafts[c.id]?.on);
  const totalUsd = chosen.reduce((s, c) => {
    const d = drafts[c.id];
    const r = rate.get(d.currency);
    const a = amountOf(d);
    return r && Number.isFinite(a) ? s + a * r : s;
  }, 0);
  const missingRate = [...new Set(chosen.map((c) => drafts[c.id].currency).filter((cur) => !rate.has(cur)))];
  const cashCurrencies = [...new Set(chosen.filter((c) => IN_CASHBOOK.has(drafts[c.id].paidBy)).map((c) => drafts[c.id].currency))].sort();
  const set = (id: string, patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  const allOn = src.costs.length > 0 && src.costs.every((c) => drafts[c.id]?.on);

  async function add() {
    setNote(null);
    for (const c of chosen) {
      const d = drafts[c.id];
      const what = `${cap(lab(c.category))}${d.location ? ` · ${d.location}` : ""}`;
      if (!(amountOf(d) > 0)) return setNote(`${what}: enter an amount greater than zero.`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return setNote(`${what}: enter the date it was paid.`);
      if (d.date > todayIso) return setNote(`${what}: the date is after today.`);
    }
    setSaving(true);
    const res = await fetch("/api/trip-costs/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tripId: trip.trip_id,
        lines: chosen.map((c) => {
          const d = drafts[c.id];
          const l = num(d.liters);
          const p = num(d.price);
          return {
            category: c.category,
            amount: amountOf(d),
            currency: d.currency,
            incurredOn: d.date,
            location: d.location,
            description: d.description,
            paidBy: d.paidBy,
            liters: l > 0 && p > 0 ? l : null,
            pricePerLiter: l > 0 && p > 0 ? p : null,
            emptyReturn: d.emptyReturn,
            cashAccountId: IN_CASHBOOK.has(d.paidBy) ? accounts[d.currency] ?? null : null,
          };
        }),
      }),
    }).catch(() => null);
    setSaving(false);
    if (!res) return setNote("Couldn't add them. Check the connection and try again.");
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setNote(body.error || res.statusText);
    toast.success(`${body.added} cost${body.added === 1 ? "" : "s"} added · ${m2(body.amountUsd)}`);
    await onSaved();
  }

  return (
    <div className="recall">
      <div className="panel-body recall-top">
        <div className="field">
          <label htmlFor="rcSource">Costs from</label>
          <select id="rcSource" value={src.trip.trip_id} onChange={(e) => setSourceId(e.target.value)}>
            {recall.sources.map((s) => (
              <option key={s.trip_id} value={s.trip_id}>
                {s.trip_no} · loaded {shortDay(s.actual_load_date)}{s.fleet_no ? ` · ${s.fleet_no}` : ""} · {s.costs} cost{s.costs === 1 ? "" : "s"} · {m2(s.cost_usd)}
              </option>
            ))}
          </select>
          <div className="hint">
            Trips on {trip.route}{(trip.borders ?? []).length ? ` via ${(trip.borders ?? []).join(", ")}` : ""}, newest first. Tick what this trip paid, change anything that was different, and add them.
          </div>
        </div>
        <label className="recall-all">
          <input type="checkbox" checked={allOn} onChange={() => setDrafts((all) => Object.fromEntries(Object.entries(all).map(([k, d]) => [k, { ...d, on: !allOn }])))} />
          Tick all
        </label>
      </div>

      <ul className="recall-lines">
        {groups.filter((g) => g.costs.length).map((g) => (
          <Fragment key={g.leg.key}>
            <li className="recall-leg">{g.leg.title}</li>
            {g.costs.map(({ cost: c }) => {
              const d = drafts[c.id];
              if (!d) return null;
              const usual = recall.usual[costKey({ category: c.category, location: d.location || null, currency: d.currency })];
              const day = src.trip.actual_load_date ? daysBetween(src.trip.actual_load_date, c.incurred_on) + 1 : null;
              const fuel = c.category === "fuel";
              const computed = num(d.liters) > 0 && num(d.price) > 0;
              return (
                <li key={c.id} className={"recall-line" + (d.on ? " on" : "")}>
                  <label className="recall-head">
                    <input type="checkbox" checked={d.on} onChange={() => set(c.id, { on: !d.on })} />
                    <span>
                      <b>{cap(lab(c.category))}{d.location ? ` · ${d.location}` : ""}</b>
                      {d.emptyReturn ? <span className="pill violet">empty return</span> : null}
                      {d.dup ? <span className="pill warn" title={`This trip already has ${lab(d.dup.category)}${d.dup.location ? " at " + d.dup.location : ""} on ${d.dup.incurred_on}`}>already recorded {shortDay(d.dup.incurred_on)}</span> : null}
                    </span>
                  </label>
                  <div className="recall-was">
                    last time {amt(Number(c.amount), c.currency)}{day !== null ? `, day ${day}` : ""}
                    {usual ? ` · usually ${amt(usual.median, c.currency)} (${usual.trips} trips${usual.low !== usual.high ? `, ${amt(usual.low)}–${amt(usual.high)}` : ""})` : ""}
                  </div>
                  {d.on ? (
                    <>
                      <div className="recall-fields">
                        <label>
                          <span>Amount</span>
                          <input type="number" step="0.01" min="0" inputMode="decimal" value={computed ? String(amountOf(d)) : d.amount} readOnly={computed} onChange={(e) => set(c.id, { amount: e.target.value })} aria-label={`Amount for ${lab(c.category)}`} />
                        </label>
                        <label>
                          <span>Currency</span>
                          <select value={d.currency} onChange={(e) => set(c.id, { currency: e.target.value })} aria-label={`Currency for ${lab(c.category)}`}>
                            {[...new Set([d.currency, ...curOpts])].map((cur) => <option key={cur}>{cur}</option>)}
                          </select>
                        </label>
                        <label>
                          <span>Date</span>
                          <input type="date" value={d.date} max={todayIso} onChange={(e) => set(c.id, { date: e.target.value, capped: false })} aria-label={`Date for ${lab(c.category)}`} />
                        </label>
                      </div>
                      {d.capped ? <div className="recall-hint">Set to today: the same day of this trip&apos;s journey hasn&apos;t come yet.</div> : null}
                      <button type="button" className="recall-more" aria-expanded={d.open} onClick={() => set(c.id, { open: !d.open })}>
                        {d.open ? "Fewer details" : `More: ${[d.description ? "description" : null, "place", "who paid", fuel ? "litres" : null].filter(Boolean).join(", ")}`}
                      </button>
                      {d.open ? (
                        <div className="recall-fields more">
                          {fuel ? (
                            <>
                              <label><span>Litres</span><input type="number" step="0.01" min="0" inputMode="decimal" value={d.liters} onChange={(e) => set(c.id, { liters: e.target.value })} /></label>
                              <label><span>Price per litre</span><input type="number" step="0.0001" min="0" inputMode="decimal" value={d.price} onChange={(e) => set(c.id, { price: e.target.value })} /></label>
                            </>
                          ) : null}
                          <label className="wide"><span>Place</span><input type="text" value={d.location} onChange={(e) => set(c.id, { location: e.target.value })} /></label>
                          <label className="wide"><span>Description</span><input type="text" value={d.description} onChange={(e) => set(c.id, { description: e.target.value })} /></label>
                          <label>
                            <span>Paid by</span>
                            <select value={d.paidBy} onChange={(e) => set(c.id, { paidBy: e.target.value })}>
                              {PAYERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                            </select>
                          </label>
                          <label className="check"><input type="checkbox" checked={d.emptyReturn} onChange={(e) => set(c.id, { emptyReturn: e.target.checked })} /> Empty return</label>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </li>
              );
            })}
          </Fragment>
        ))}
      </ul>

      <div className="panel-body recall-foot">
        {cashCurrencies.map((cur) => (
          <div key={cur} className="recall-acct">
            <div className="recall-acct-cur">{cur} costs paid by office, agent or card</div>
            <AccountPick currency={cur} onChange={(id) => setAccounts((a) => (a[cur] === id ? a : { ...a, [cur]: id }))} />
          </div>
        ))}
        {missingRate.length ? <div className="note warn">No exchange rate on file for {missingRate.join(", ")}: add one under Admin before these can be added.</div> : null}
        {note ? <div className="note bad">{note}</div> : null}
        <button type="button" className="primary" disabled={!chosen.length || saving || missingRate.length > 0} onClick={add}>
          {saving ? "Adding…" : chosen.length ? `Add ${chosen.length} cost${chosen.length === 1 ? "" : "s"} · about ${m2(totalUsd)}` : "Tick the costs to add"}
        </button>
        <div className="hint">Each becomes one of this trip&apos;s costs at today&apos;s exchange rate, as if typed in. Receipts aren&apos;t copied: attach this trip&apos;s by editing the cost.</div>
      </div>
    </div>
  );
}

// "Paid from" for the ticked office, agent and card costs in one currency:
// optional, as on a single cost.
function AccountPick({ currency, onChange }: { currency: string; onChange: (id: string | null) => void }) {
  const choice = useCashAccountChoice("out", currency, { optional: true });
  useEffect(() => {
    onChange(choice.submitted);
  }, [choice.submitted, onChange]);
  return <CashAccountField id={`rcAccount${currency}`} direction="out" currency={currency} choice={choice} />;
}
