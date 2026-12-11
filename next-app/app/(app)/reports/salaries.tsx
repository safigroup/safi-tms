"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { m2 } from "@/lib/format";
import { CashAccountField, useCashAccountChoice } from "@/lib/components/CashAccountField";
import { LoadingRows } from "@/lib/components/Loading";
import { defaultSalaryMonth, monthName, salaryPayday, type LastSalary, type SalaryLine } from "@/lib/trucks/salaries";
import type { BootstrapPayload } from "@/lib/types";

// Reports → All trucks → Driver salaries: a month's salaries, truck by
// truck (GET/POST /api/truck-costs/salaries, lib/trucks/salaries.ts). Each
// line is suggested from the month's trips and the driver's last salary:
// tick what was paid, change what was different, record them together.
// Each becomes a Driver salary cost on its truck, dated the day paid.

type Draft = {
  key: string;
  on: boolean;
  truckId: string;
  driverId: string;
  amount: string;
  currency: string;
  // Changed by hand: a different driver no longer refills it.
  touched: boolean;
  line: SalaryLine | null;
};

type Suggestions = { month: string; lines: SalaryLine[]; last: Record<string, LastSalary> };

const num = (s: string) => {
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};

export function SalariesPanel({ data, curOpts, todayIso, onSaved, onClose }: {
  data: BootstrapPayload;
  curOpts: string[];
  todayIso: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState(() => defaultSalaryMonth(todayIso));
  // Paid at the end of the month: the month's last day until changed.
  const [paidOnTyped, setPaidOnTyped] = useState<string | null>(null);
  const paidOn = paidOnTyped ?? salaryPayday(month, todayIso);
  const [got, setGot] = useState<Suggestions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [accounts, setAccounts] = useState<Record<string, string | null>>({});
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const firstCurrency = curOpts[0] ?? "USD";

  const truckById = new Map(data.trucks.map((t) => [t.id, t]));
  const driverById = new Map(data.drivers.map((d) => [d.id, d]));
  const activeDrivers = data.drivers.filter((d) => d.is_active).sort((a, b) => a.full_name.localeCompare(b.full_name));

  useEffect(() => {
    let current = true;
    fetch(`/api/truck-costs/salaries?month=${month}`)
      .then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => ({})) }))
      .then(({ ok, body }) => {
        if (!current) return;
        if (!ok) return setError(body.error || "Couldn't load the month's salaries.");
        const s = body as Suggestions;
        setError(null);
        setGot(s);
        setDrafts(s.lines.map((l, i) => ({
          key: `s${i}`,
          on: !!l.driverId && l.amount !== null && !l.recorded.length,
          truckId: l.truckId,
          driverId: l.driverId ?? "",
          amount: l.amount !== null ? String(l.amount) : "",
          currency: l.currency ?? firstCurrency,
          touched: false,
          line: l,
        })));
      })
      .catch(() => current && setError("Couldn't load the month's salaries."));
    return () => {
      current = false;
    };
  }, [month, reload, firstCurrency]);

  const set = (key: string, patch: Partial<Draft>) => setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  // Another driver: their last salary, unless the amount was typed.
  function pickDriver(d: Draft, driverId: string) {
    const last = got?.last[driverId];
    set(d.key, d.touched || !last ? { driverId } : { driverId, amount: String(last.amount), currency: last.currency });
  }
  function addLine() {
    const truck = data.trucks.find((t) => t.is_active) ?? data.trucks[0];
    if (!truck) return;
    setDrafts((all) => [...all, { key: `a${Date.now()}`, on: true, truckId: truck.id, driverId: "", amount: "", currency: curOpts[0] ?? "USD", touched: false, line: null }]);
  }
  const onAccount = useCallback((cur: string, id: string | null) => setAccounts((a) => (a[cur] === id ? a : { ...a, [cur]: id })), []);

  const chosen = drafts.filter((d) => d.on);
  const rate = (cur: string) => (cur === "USD" ? 1 : data.fx.find((r) => r.currency === cur)?.rate_to_usd);
  const currencies = [...new Set(chosen.map((d) => d.currency))].sort();
  const missingRate = currencies.filter((c) => rate(c) === undefined);
  const totalUsd = chosen.reduce((s, d) => s + num(d.amount) * Number(rate(d.currency) ?? 0), 0);
  const allOn = drafts.length > 0 && drafts.every((d) => d.on);
  const name = monthName(month);

  async function record() {
    setNote(null);
    const bad = chosen.find((d) => !d.driverId || num(d.amount) <= 0);
    if (bad) {
      return setNote(`${truckById.get(bad.truckId)?.fleet_no ?? "A line"}: ${!bad.driverId ? "pick the driver" : "enter the amount"}, or untick it.`);
    }
    setSaving(true);
    const res = await fetch("/api/truck-costs/salaries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        month,
        paidOn,
        lines: chosen.map((d) => ({ truckId: d.truckId, driverId: d.driverId, amount: num(d.amount), currency: d.currency, cashAccountId: accounts[d.currency] ?? null })),
      }),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return setNote(body.error || res.statusText);
    toast.success(`${body.added} salar${body.added === 1 ? "y" : "ies"} for ${name} recorded · ${m2(body.amountUsd)}`);
    setReload((n) => n + 1);
    onSaved();
  }

  return (
    <section className="panel salaries">
      <div className="panel-head">
        <h2>Driver salaries</h2>
        <button type="button" className="act sm" onClick={onClose}>Close</button>
      </div>
      <div className="panel-body recall-top">
        <div className="salaries-when">
          <div className="field">
            <label htmlFor="salMonth">Salaries for</label>
            <input id="salMonth" type="month" value={month} max={todayIso.slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="salPaid">Paid on</label>
            <input id="salPaid" type="date" value={paidOn} max={todayIso} onChange={(e) => setPaidOnTyped(e.target.value || null)} />
          </div>
        </div>
        <div className="hint">
          Paid on starts at the month&apos;s last day. One line per truck and driver, from {name}&apos;s trips. A driver switched to another truck during the month has the salary split by the days on each truck&apos;s trips. Amounts are each driver&apos;s last salary: change what was different, untick what wasn&apos;t paid.
        </div>
        {drafts.length ? (
          <label className="recall-all">
            <input type="checkbox" checked={allOn} onChange={() => setDrafts((all) => all.map((d) => ({ ...d, on: !allOn })))} />
            Tick all
          </label>
        ) : null}
      </div>

      {error ? <div className="panel-body"><div className="note bad">{error}</div></div>
        : !got || got.month !== month ? <LoadingRows rows={4} />
          : (
            <ul className="recall-lines">
              {!drafts.length ? <li className="empty">No trucks to pay for in {name}.</li> : null}
              {drafts.map((d) => {
                const truck = truckById.get(d.truckId);
                const l = d.line;
                const last = d.driverId ? got.last[d.driverId] : undefined;
                const driverName = driverById.get(d.driverId)?.full_name;
                return (
                  <li key={d.key} className={"recall-line" + (d.on ? " on" : "")}>
                    <label className="recall-head">
                      <input type="checkbox" checked={d.on} onChange={() => set(d.key, { on: !d.on })} aria-label={`Pay ${truck?.fleet_no ?? "this line"}`} />
                      <span>
                        <b>{truck ? `${truck.fleet_no} · ${truck.horse_reg}` : "Truck"}{driverName && !d.on ? ` · ${driverName}` : ""}</b>
                        {l?.basis === "split" ? <span className="pill violet">split</span> : null}
                        {l?.recorded.length ? (
                          <span className="pill warn" title="Already recorded for this month: tick it only if this is another payment.">
                            already recorded {l.recorded.map((r) => m2(r.amount, r.currency)).join(" + ")}
                          </span>
                        ) : null}
                      </span>
                    </label>
                    <div className="recall-was">
                      {!l ? "Added by hand."
                        : l.basis === "only" ? `${l.days} day${l.days === 1 ? "" : "s"} on its trips in ${name}.`
                          : l.basis === "split" ? `${l.days} of this driver's ${l.allDays} days on trips in ${name}, so that share of the salary.`
                            : l.basis === "waiting" ? `No trips in ${name}; still its driver.`
                              : `No trips in ${name}, and no driver to suggest.`}
                      {last ? ` Last salary ${m2(last.amount, last.currency)} (${monthName(last.month)}).` : d.driverId ? " No salary recorded for this driver yet." : ""}
                    </div>
                    {d.on ? (
                      <div className="recall-fields">
                        {!l ? (
                          <label>
                            <span>Truck</span>
                            <select value={d.truckId} onChange={(e) => set(d.key, { truckId: e.target.value })}>
                              {data.trucks.map((t) => <option key={t.id} value={t.id}>{t.fleet_no} — {t.horse_reg}</option>)}
                            </select>
                          </label>
                        ) : null}
                        <label>
                          <span>Driver</span>
                          <select value={d.driverId} onChange={(e) => pickDriver(d, e.target.value)} aria-label={`Driver for ${truck?.fleet_no ?? "this line"}`}>
                            <option value="">Pick the driver</option>
                            {(driverName && !activeDrivers.some((x) => x.id === d.driverId) ? [driverById.get(d.driverId)!, ...activeDrivers] : activeDrivers).map((x) => (
                              <option key={x.id} value={x.id}>{x.full_name}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          <span>Amount</span>
                          <input type="number" step="0.01" min="0" inputMode="decimal" value={d.amount} onChange={(e) => set(d.key, { amount: e.target.value, touched: true })} aria-label={`Amount for ${truck?.fleet_no ?? "this line"}`} />
                        </label>
                        <label>
                          <span>Currency</span>
                          <select value={d.currency} onChange={(e) => set(d.key, { currency: e.target.value, touched: true })} aria-label={`Currency for ${truck?.fleet_no ?? "this line"}`}>
                            {[...new Set([d.currency, ...curOpts])].map((c) => <option key={c}>{c}</option>)}
                          </select>
                        </label>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

      <div className="panel-body recall-foot">
        <button type="button" className="act sm" onClick={addLine}>+ Add a line</button>
        {currencies.map((cur) => (
          <div key={cur} className="recall-acct">
            <div className="recall-acct-cur">{cur} salaries</div>
            <AccountPick currency={cur} onChange={onAccount} />
          </div>
        ))}
        {missingRate.length ? <div className="note warn">No exchange rate on file for {missingRate.join(", ")}: add one under Admin first.</div> : null}
        {note ? <div className="note bad">{note}</div> : null}
        <button type="button" className="primary" disabled={!chosen.length || saving || missingRate.length > 0 || !got} onClick={record}>
          {saving ? "Recording…" : chosen.length ? `Record ${chosen.length} salar${chosen.length === 1 ? "y" : "ies"} · about ${m2(totalUsd)}` : "Tick the salaries to record"}
        </button>
        <div className="hint">
          Each becomes a Driver salary cost on its truck, dated the day paid, and counts in that truck&apos;s owning costs. With an account chosen it&apos;s on that account&apos;s cashbook statement, so don&apos;t also enter these under Salaries &amp; wages in the Cashbook.
        </div>
      </div>
    </section>
  );
}

// "Paid from" for the ticked salaries in one currency.
function AccountPick({ currency, onChange }: { currency: string; onChange: (currency: string, id: string | null) => void }) {
  const choice = useCashAccountChoice("out", currency);
  useEffect(() => {
    onChange(currency, choice.submitted);
  }, [currency, choice.submitted, onChange]);
  return <CashAccountField id={`salAccount${currency}`} direction="out" currency={currency} choice={choice} />;
}
