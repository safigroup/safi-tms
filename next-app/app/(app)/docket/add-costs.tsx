"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { m2, today } from "@/lib/format";
import { prepareFile } from "@/lib/imagePrep";
import { saveCostDraft, loadCostDraft, clearCostDraft, type CostDraft } from "@/lib/costDraft";
import { AppDialog } from "@/lib/components/Dialog";
import { CashAccountField, useCashAccountChoice } from "@/lib/components/CashAccountField";
import type { BoardTrip, FxRate, TripCost } from "@/lib/types";
import { CaptureField } from "./capture";
import { CASHBOOK_PAYERS, CATS, COMMON_CATS, PAYERS } from "./cats";
import { catName, dayMonth } from "./costs-list";
import { RecallPanel } from "./recall";

// The Cost docket's Add costs pop-up. Costs are mostly typed in after the
// trip, from the driver's sheet, so it opens on "Several at once": a grid,
// a row per cost, saved together. "One cost" is the full form (receipt
// photo, cashbook account), and "Copy from a past trip" recalls an earlier
// trip's costs on the same road. What was last picked -- the mode, who
// paid -- is remembered in this browser.

type Mode = "grid" | "one" | "recall";
const MODES: { key: Mode; label: string }[] = [
  { key: "grid", label: "Several at once" },
  { key: "one", label: "One cost" },
  { key: "recall", label: "Copy from a past trip" },
];
const MODE_KEY = "safi:docket-add-mode";
const PAID_KEY = "safi:docket-paid-by";

const remembered = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not remembered; nothing else depends on it
  }
};

// The latest rate on file for each currency, as the server freezes onto a cost.
function latestRates(fx: FxRate[]) {
  const rates = new Map<string, number>([["USD", 1]]);
  for (const r of [...fx].sort((a, b) => b.effective_on.localeCompare(a.effective_on))) {
    if (!rates.has(r.currency)) rates.set(r.currency, Number(r.rate_to_usd));
  }
  return rates;
}

// The places a cost on this trip was likely paid: the route's ends and
// borders (each town of a pair), then those already on the trip's costs.
function tripPlaces(trip: BoardTrip, costs: TripCost[]) {
  const town = (s: string) => s.replace(/,\s*[A-Z]{2}$/, "").trim();
  const out: string[] = [];
  const add = (p: string | null | undefined) => {
    const t = p ? town(p) : "";
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  add(trip.origin);
  for (const b of trip.borders ?? []) b.split("/").forEach(add);
  add(trip.destination);
  for (const c of [...costs].sort((a, b) => b.incurred_on.localeCompare(a.incurred_on))) add(c.location);
  return out.slice(0, 12);
}

const utc = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const addDays = (iso: string, n: number) => new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10);
// "day 5": the trip's fifth day, counting its loading day as the first.
const tripDay = (trip: BoardTrip, iso: string) => {
  const start = trip.actual_load_date || trip.planned_load_date;
  if (!start || !iso) return "";
  const n = Math.round((utc(iso) - utc(start)) / 86400000) + 1;
  return n >= 1 ? `day ${n}` : "";
};

// Who paid, by default: the last choice in this browser, else Office --
// what most costs are.
const defaultPayer = () => {
  const p = remembered(PAID_KEY);
  return p && PAYERS.some(([k]) => k === p) ? p : "office";
};

export function AddCostsDialog({
  trip,
  costs,
  fx,
  curOpts,
  timeZone,
  onClose,
  onSaved,
}: {
  trip: BoardTrip;
  costs: TripCost[];
  fx: FxRate[];
  curOpts: string[];
  timeZone: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>(() => {
    const saved = remembered(MODE_KEY);
    if (saved === "grid" || saved === "one" || saved === "recall") return saved;
    return typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches ? "one" : "grid";
  });
  const [busy, setBusy] = useState(false);
  // Something typed that isn't saved yet: closing asks first.
  const [dirty, setDirty] = useState(false);

  function pick(m: Mode) {
    setMode(m);
    remember(MODE_KEY, m);
  }

  function close() {
    if (dirty && !confirm("Close without adding what you've typed?")) return;
    onClose();
  }

  return (
    <AppDialog
      className="dk-dialog"
      kicker={`${trip.trip_no} · ${trip.customer}`}
      title="Add costs"
      busy={busy}
      onClose={close}
    >
      <div className="dk-modes" role="tablist" aria-label="How to add">
        {MODES.map((m) => (
          <button key={m.key} type="button" role="tab" aria-selected={mode === m.key} className={mode === m.key ? "on" : ""} onClick={() => pick(m.key)}>{m.label}</button>
        ))}
      </div>
      {mode === "grid" ? (
        <SeveralAtOnce trip={trip} costs={costs} fx={fx} curOpts={curOpts} timeZone={timeZone} setBusy={setBusy} onDirty={setDirty} onCancel={close} onSaved={async () => { await onSaved(); onClose(); }} />
      ) : mode === "one" ? (
        <OneCost trip={trip} costs={costs} fx={fx} curOpts={curOpts} timeZone={timeZone} setBusy={setBusy} onDirty={setDirty} onSaved={onSaved} onDone={onClose} />
      ) : (
        <div className="dk-recall">
          <RecallPanel trip={trip} existing={costs} fx={fx} curOpts={curOpts} timeZone={timeZone} onSaved={async () => { await onSaved(); onClose(); }} />
        </div>
      )}
    </AppDialog>
  );
}

// ---------------------------------------------------------------- the grid

type Row = { key: number; date: string; cat: string; place: string; amount: string; cur: string; paid: string; liters: string; note: string };
const blankish = (r: Row) => !r.cat && !r.amount.trim() && !r.note.trim();
// Each row's own key, so rows can be removed and added without React
// mixing up what was typed where.
let rowSeq = 0;
const rowKey = () => ++rowSeq;

function SeveralAtOnce({
  trip,
  costs,
  fx,
  curOpts,
  timeZone,
  setBusy,
  onDirty,
  onCancel,
  onSaved,
}: {
  trip: BoardTrip;
  costs: TripCost[];
  fx: FxRate[];
  curOpts: string[];
  timeZone: string;
  setBusy: (b: boolean) => void;
  onDirty: (d: boolean) => void;
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const todayIso = today(timeZone);
  const rates = useMemo(() => latestRates(fx), [fx]);
  const places = useMemo(() => tripPlaces(trip, costs), [trip, costs]);
  // Catching up after the trip: start where its costs so far stop, else on
  // its loading day.
  const startDate = useMemo(() => {
    const latest = costs.reduce((d, c) => (c.incurred_on > d ? c.incurred_on : d), "");
    return latest || trip.actual_load_date || trip.planned_load_date || todayIso;
  }, [costs, trip, todayIso]);
  const startCur = costs[0]?.currency || "USD";
  const blank = (from?: Partial<Row>): Row => ({
    key: rowKey(),
    date: from?.date ?? startDate,
    cat: "",
    place: from?.place ?? "",
    amount: "",
    cur: from?.cur ?? startCur,
    paid: from?.paid ?? defaultPayer(),
    liters: "",
    note: "",
  });
  const [rows, setRows] = useState<Row[]>(() => Array.from({ length: 5 }, () => blank()));
  const [problems, setProblems] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const table = useRef<HTMLTableElement>(null);

  const filled = rows.filter((r) => !blankish(r));
  const usd = filled.reduce((s, r) => {
    const n = Number(r.amount.replace(/,/g, ""));
    const rate = rates.get(r.cur);
    return s + (Number.isFinite(n) && rate !== undefined ? n * rate : 0);
  }, 0);

  // A change to a row also carries its date, place, currency and payer to
  // the empty rows below it: a sheet is usually typed in order.
  function change(key: number, patch: Partial<Row>) {
    onDirty(true);
    setProblems((p) => {
      if (!(key in p)) return p;
      const next = { ...p };
      delete next[key];
      return next;
    });
    setRows((rs) => {
      const i = rs.findIndex((r) => r.key === key);
      const carry: Partial<Row> = {};
      for (const f of ["date", "place", "cur", "paid"] as const) if (f in patch) carry[f] = patch[f];
      return rs.map((r, j) => (j === i ? { ...r, ...patch } : j > i && blankish(r) && Object.keys(carry).length ? { ...r, ...carry } : r));
    });
    if (patch.paid) remember(PAID_KEY, patch.paid);
  }

  function addRows(n: number) {
    setRows((rs) => [...rs, ...Array.from({ length: n }, () => blank(rs[rs.length - 1]))]);
  }

  function removeRow(key: number) {
    setRows((rs) => (rs.length > 1 ? rs.filter((r) => r.key !== key) : [blank()]));
  }

  // Enter moves down a row (adding one at the end); Ctrl/⌘+Enter adds them all.
  function onKey(e: KeyboardEvent<HTMLTableElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) {
      void save();
      return;
    }
    const cell = (e.target as HTMLElement).closest("td");
    const tr = cell?.parentElement as HTMLTableRowElement | null;
    if (!cell || !tr) return;
    const col = cell.cellIndex;
    const nextTr = tr.nextElementSibling as HTMLTableRowElement | null;
    const focusIn = (row: HTMLTableRowElement | null) => (row?.cells[col]?.querySelector("input, select") as HTMLElement | null)?.focus();
    if (nextTr) focusIn(nextTr);
    else {
      addRows(1);
      requestAnimationFrame(() => focusIn(table.current?.tBodies[0]?.lastElementChild as HTMLTableRowElement | null));
    }
  }

  function check(): Record<number, string> {
    const out: Record<number, string> = {};
    for (const r of filled) {
      const n = Number(r.amount.replace(/,/g, ""));
      if (!r.cat) out[r.key] = "Pick a category.";
      else if (!(n > 0)) out[r.key] = "Enter an amount greater than zero.";
      else if (!r.date) out[r.key] = "Enter the date it was paid.";
      else if (r.date > todayIso) out[r.key] = "The date is after today.";
      else if (!rates.has(r.cur)) out[r.key] = `No exchange rate on file for ${r.cur}.`;
    }
    return out;
  }

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (saving) return;
    setError(null);
    if (!filled.length) return setError("Type at least one cost.");
    const found = check();
    setProblems(found);
    if (Object.keys(found).length) return setError(`${Object.keys(found).length === 1 ? "One row needs" : `${Object.keys(found).length} rows need`} a look.`);
    setSaving(true);
    setBusy(true);
    const res = await fetch("/api/trip-costs/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tripId: trip.trip_id,
        lines: filled.map((r) => ({
          category: r.cat,
          amount: Number(r.amount.replace(/,/g, "")),
          currency: r.cur,
          incurredOn: r.date,
          location: r.place,
          description: r.note,
          paidBy: r.paid,
          liters: r.cat === "fuel" && r.liters ? Number(r.liters) : null,
          // the litres alone: the amount stays what was paid
          pricePerLiter: null,
          emptyReturn: false,
        })),
      }),
    }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    setSaving(false);
    setBusy(false);
    if (!res || !res.ok) {
      if (typeof body.line === "number" && filled[body.line]) setProblems({ [filled[body.line].key]: String(body.error).replace(/^Line \d+: /, "") });
      return setError(body.error || "Couldn't add them. Try again.");
    }
    toast.success(`Added ${body.added} cost${body.added === 1 ? "" : "s"} · ${m2(body.amountUsd)}`);
    onDirty(false);
    await onSaved();
  }

  return (
    <form className="dk-grid-form" onSubmit={save}>
      <p className="dk-lead">Type them as they are on the driver&apos;s sheet. Tab moves across, Enter goes down a row; empty rows are left out. Receipts can be added to each cost afterwards.</p>
      {error ? <div className="note bad" role="alert">{error}</div> : null}
      <datalist id="dk-places">{places.map((p) => <option key={p} value={p} />)}</datalist>
      <div className="dk-grid-wrap">
        <table className="dk-grid" ref={table} onKeyDown={onKey}>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Category</th>
              <th scope="col">Place</th>
              <th scope="col" className="num">Amount</th>
              <th scope="col">Currency</th>
              <th scope="col">Paid by</th>
              <th scope="col" className="num">Litres</th>
              <th scope="col">Note</th>
              <th scope="col"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const bad = problems[r.key];
              const label = (f: string) => `${f}, row ${i + 1}`;
              return (
                <tr key={r.key} className={bad ? "bad" : ""} aria-invalid={bad ? true : undefined}>
                  <td>
                    <input type="date" aria-label={label("Date")} max={todayIso} value={r.date} onChange={(e) => change(r.key, { date: e.target.value })} />
                    <span className="dk-day">{tripDay(trip, r.date)}</span>
                  </td>
                  <td>
                    <select aria-label={label("Category")} value={r.cat} onChange={(e) => change(r.key, { cat: e.target.value })}>
                      <option value="">Pick…</option>
                      {CATS.map((c) => <option key={c} value={c}>{catName(c)}</option>)}
                    </select>
                  </td>
                  <td><input type="text" list="dk-places" aria-label={label("Place")} value={r.place} onChange={(e) => change(r.key, { place: e.target.value })} /></td>
                  <td><input type="text" inputMode="decimal" className="num" aria-label={label("Amount")} placeholder="0.00" value={r.amount} onChange={(e) => change(r.key, { amount: e.target.value })} /></td>
                  <td>
                    <select aria-label={label("Currency")} value={r.cur} onChange={(e) => change(r.key, { cur: e.target.value })}>
                      {[...new Set([r.cur, ...curOpts])].map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </td>
                  <td>
                    <select aria-label={label("Paid by")} value={r.paid} onChange={(e) => change(r.key, { paid: e.target.value })}>
                      {PAYERS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </td>
                  <td><input type="text" inputMode="decimal" className="num" aria-label={label("Litres")} disabled={r.cat !== "fuel"} placeholder={r.cat === "fuel" ? "L" : ""} value={r.cat === "fuel" ? r.liters : ""} onChange={(e) => change(r.key, { liters: e.target.value })} /></td>
                  <td><input type="text" aria-label={label("Note")} value={r.note} onChange={(e) => change(r.key, { note: e.target.value })} /></td>
                  <td><button type="button" className="dk-x" aria-label={`Remove row ${i + 1}`} onClick={() => removeRow(r.key)}>×</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {Object.keys(problems).length ? (
        <ul className="dk-problems">
          {rows.map((r, i) => (problems[r.key] ? <li key={r.key}>Row {i + 1}: {problems[r.key]}</li> : null))}
        </ul>
      ) : null}
      <button type="button" className="act sm dk-more-rows" onClick={() => addRows(5)}>+ 5 more rows</button>
      <div className="dk-dfoot">
        <div className="dk-dfoot-sum">
          <b>{filled.length ? `${filled.length} cost${filled.length === 1 ? "" : "s"} · ${m2(usd)}` : "Nothing typed yet"}</b>
          <span>at the latest rates on file; each cost keeps the rate it&apos;s saved with</span>
        </div>
        <div className="rec-btns">
          <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled={saving || !filled.length}>{saving ? "Adding…" : `Add ${filled.length || ""} cost${filled.length === 1 ? "" : "s"}`}</button>
        </div>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- one cost

const emptyDraft = (when: string, paid: string): CostDraft => ({ cat: "", amt: "", cur: "", when, desc: "", loc: "", paid, ref: "", liters: "", pricePerLiter: "", emptyReturn: false });
// Something was actually typed (not just the defaults picked): worth keeping
// if the tab closes, and worth saying so when it comes back.
const typed = (d: CostDraft | null) => !!d && !!(d.amt || d.desc || d.ref || d.liters || d.pricePerLiter);

function OneCost({
  trip,
  costs,
  fx,
  curOpts,
  timeZone,
  setBusy,
  onDirty,
  onSaved,
  onDone,
}: {
  trip: BoardTrip;
  costs: TripCost[];
  fx: FxRate[];
  curOpts: string[];
  timeZone: string;
  setBusy: (b: boolean) => void;
  onDirty: (d: boolean) => void;
  onSaved: () => Promise<void>;
  onDone: () => void;
}) {
  const todayIso = today(timeZone);
  const tripId = trip.trip_id;
  const latest = costs.reduce((d, c) => (c.incurred_on > d ? c.incurred_on : d), "");
  const [draft, setDraft] = useState<CostDraft>(() => {
    const saved = loadCostDraft(tripId);
    return typed(saved) ? { ...emptyDraft(latest || todayIso, defaultPayer()), ...saved } : emptyDraft(latest || todayIso, defaultPayer());
  });
  const [restored] = useState(() => typed(loadCostDraft(tripId)));
  const [file, setFile] = useState<File | null>(null);
  const [more, setMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const places = useMemo(() => tripPlaces(trip, costs), [trip, costs]);

  const cur = draft.cur || costs[0]?.currency || "USD";
  const fxRate = useMemo(() => [...fx].filter((r) => r.currency === cur).sort((a, b) => b.effective_on.localeCompare(a.effective_on))[0], [fx, cur]);
  const rate = cur === "USD" ? 1 : fxRate ? Number(fxRate.rate_to_usd) : undefined;
  const amt = parseFloat(draft.amt);
  const inCashbook = CASHBOOK_PAYERS.includes(draft.paid);
  const account = useCashAccountChoice("out", cur, { optional: true });

  // Quick dates: where the trip's costs stop, the day after, and today.
  const dates = [...new Set([latest, latest ? addDays(latest, 1) : "", todayIso].filter((d) => d && d <= todayIso))];

  function update(patch: Partial<CostDraft>) {
    onDirty(true);
    const next = { ...draft, ...patch };
    if (("liters" in patch || "pricePerLiter" in patch) && next.cat === "fuel") {
      const l = parseFloat(next.liters);
      const p = parseFloat(next.pricePerLiter);
      if (l > 0 && p > 0) next.amt = (l * p).toFixed(2);
    }
    setDraft(next);
    if (typed(next)) saveCostDraft(tripId, next);
    else clearCostDraft(tripId);
    if (patch.paid) remember(PAID_KEY, patch.paid);
  }

  async function save(another: boolean) {
    setNote(null);
    if (!draft.cat) return setNote("Pick a category.");
    if (!Number.isFinite(amt) || amt <= 0) return setNote("Enter an amount greater than zero.");
    if (rate === undefined) return setNote(`No exchange rate on file for ${cur}.`);
    if (!draft.when) return setNote("Enter the date it was paid.");
    setSaving(true);
    setBusy(true);
    try {
      let receiptPath: string | null = null;
      if (file) {
        const ready = await prepareFile(file);
        const form = new FormData();
        form.append("file", ready);
        form.append("tripId", tripId);
        const up = await fetch("/api/storage/upload", { method: "POST", body: form });
        if (!up.ok) throw new Error((await up.json().catch(() => ({}))).error || "the receipt didn't upload");
        receiptPath = (await up.json()).path;
      }
      const res = await fetch("/api/trip-costs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tripId,
          category: draft.cat,
          amount: amt,
          currency: cur,
          incurredOn: draft.when,
          description: draft.desc.trim() || null,
          location: draft.loc.trim() || null,
          paidBy: draft.paid,
          cashAccountId: inCashbook ? account.submitted : null,
          receiptRef: draft.ref.trim() || null,
          receiptPath,
          liters: draft.cat === "fuel" ? draft.liters || null : null,
          pricePerLiter: draft.cat === "fuel" ? draft.pricePerLiter || null : null,
          emptyReturn: draft.emptyReturn,
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
      toast.success(`${catName(draft.cat)} · ${m2(amt, cur)}${cur !== "USD" ? ` → ${m2(amt * rate)}` : ""}`);
      clearCostDraft(tripId);
      onDirty(false);
      await onSaved();
      if (another) {
        // The next one is usually the same day, place, currency and payer.
        const next = { ...emptyDraft(draft.when, draft.paid), cur: draft.cur, loc: draft.loc };
        setDraft(next);
        setFile(null);
        onDirty(false);
        amountRef.current?.focus();
      } else {
        onDone();
      }
    } catch (err) {
      setNote("Couldn't save: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
      setBusy(false);
    }
  }

  // Straight to the amount on a computer; on a phone the keyboard would
  // cover the form, so it waits for a tap.
  useEffect(() => {
    if (window.matchMedia("(min-width: 641px)").matches) amountRef.current?.focus();
  }, []);

  const chip = (on: boolean) => "dk-chip" + (on ? " on" : "");

  return (
    <form className="dk-one" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
      {restored ? <div className="note warn">Brought back what was being typed earlier. A receipt photo isn&apos;t kept, so attach it again if there was one.</div> : null}
      {note ? <div className="note bad" role="alert">{note}</div> : null}

      <div className="dk-one-amt">
        <div className="field">
          <label htmlFor="ocAmt">Amount</label>
          <input id="ocAmt" ref={amountRef} type="number" step="0.01" min="0" inputMode="decimal" placeholder="0.00" value={draft.amt} onChange={(e) => update({ amt: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="ocCur">Currency</label>
          <select id="ocCur" value={cur} onChange={(e) => update({ cur: e.target.value })}>
            {curOpts.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
      </div>
      <div className="dk-one-fx">
        {cur === "USD" ? "In USD: no conversion." : rate !== undefined
          ? <>{amt > 0 ? <b>≈ {m2(amt * rate)}</b> : null} at 1 {cur} = {rate.toFixed(6)} USD, the rate on file from {dayMonth(fxRate!.effective_on)}</>
          : `No exchange rate on file for ${cur}.`}
      </div>

      <fieldset className="dk-fs">
        <legend>Category</legend>
        <div className="dk-chips">
          {COMMON_CATS.map((c) => <button key={c} type="button" className={chip(draft.cat === c)} aria-pressed={draft.cat === c} onClick={() => update({ cat: c })}>{catName(c)}</button>)}
          <select aria-label="Another category" className={"dk-chip-more" + (draft.cat && !COMMON_CATS.includes(draft.cat) ? " on" : "")} value={COMMON_CATS.includes(draft.cat) ? "" : draft.cat} onChange={(e) => update({ cat: e.target.value })}>
            <option value="">More…</option>
            {CATS.filter((c) => !COMMON_CATS.includes(c)).map((c) => <option key={c} value={c}>{catName(c)}</option>)}
          </select>
        </div>
      </fieldset>

      {draft.cat === "fuel" ? (
        <div className="row">
          <div className="field">
            <label htmlFor="ocLiters">Litres</label>
            <input id="ocLiters" type="number" step="0.01" min="0" inputMode="decimal" value={draft.liters} onChange={(e) => update({ liters: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="ocPpl">Price a litre</label>
            <input id="ocPpl" type="number" step="0.0001" min="0" inputMode="decimal" value={draft.pricePerLiter} onChange={(e) => update({ pricePerLiter: e.target.value })} />
            <div className="hint">Fills in the amount; change the amount to override.</div>
          </div>
        </div>
      ) : null}

      <fieldset className="dk-fs">
        <legend>When</legend>
        <div className="dk-chips">
          {dates.map((d) => (
            <button key={d} type="button" className={chip(draft.when === d)} aria-pressed={draft.when === d} onClick={() => update({ when: d })}>
              {d === todayIso ? `Today, ${dayMonth(d)}` : [tripDay(trip, d), dayMonth(d)].filter(Boolean).join(" · ")}
            </button>
          ))}
          <input type="date" aria-label="Another date" className={"dk-chip-date" + (dates.includes(draft.when) ? "" : " on")} max={todayIso} value={draft.when} onChange={(e) => update({ when: e.target.value })} />
        </div>
      </fieldset>

      <fieldset className="dk-fs">
        <legend>Where</legend>
        <div className="dk-chips">
          {places.slice(0, 8).map((p) => <button key={p} type="button" className={chip(draft.loc === p)} aria-pressed={draft.loc === p} onClick={() => update({ loc: p })}>{p}</button>)}
          <input type="text" list="dk-places-one" aria-label="Another place" placeholder="Another place" className={"dk-chip-text" + (draft.loc && !places.slice(0, 8).includes(draft.loc) ? " on" : "")} value={places.slice(0, 8).includes(draft.loc) ? "" : draft.loc} onChange={(e) => update({ loc: e.target.value })} />
          <datalist id="dk-places-one">{places.map((p) => <option key={p} value={p} />)}</datalist>
        </div>
      </fieldset>

      <fieldset className="dk-fs">
        <legend>Paid by</legend>
        <div className="dk-seg" role="radiogroup" aria-label="Paid by">
          {PAYERS.map(([k, v]) => <button key={k} type="button" role="radio" aria-checked={draft.paid === k} className={draft.paid === k ? "on" : ""} onClick={() => update({ paid: k })}>{v}</button>)}
        </div>
      </fieldset>
      {inCashbook && cur ? <CashAccountField id="ocAccount" direction="out" currency={cur} choice={account} /> : null}

      <div className="field">
        <label htmlFor="ocDesc">Note</label>
        <input id="ocDesc" type="text" placeholder="e.g. Road permit and carbon tax" value={draft.desc} onChange={(e) => update({ desc: e.target.value })} />
      </div>

      <button type="button" className="dk-more" aria-expanded={more} onClick={() => setMore((m) => !m)}>
        {more ? "−" : "+"} Receipt photo, receipt reference, empty return
      </button>
      {more ? (
        <div className="dk-more-body">
          <div className="field">
            <label htmlFor="ocRef">Receipt reference</label>
            <input id="ocRef" type="text" value={draft.ref} onChange={(e) => update({ ref: e.target.value })} />
          </div>
          <CaptureField file={file} onChange={(f) => { onDirty(true); setFile(f); }} idleText="A photo or PDF of the receipt." />
          <label className="check" style={{ marginTop: 10 }}>
            <input type="checkbox" checked={draft.emptyReturn} onChange={(e) => update({ emptyReturn: e.target.checked })} />
            <span>On the empty return: the truck coming back with no load</span>
          </label>
        </div>
      ) : null}

      <div className="dk-dfoot">
        <div className="dk-dfoot-sum"><span>{costs.length} cost{costs.length === 1 ? "" : "s"} on this trip so far</span></div>
        <div className="rec-btns">
          <button type="button" className="ghost" disabled={saving} onClick={() => void save(true)}>Save, add another</button>
          <button type="submit" className="primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </form>
  );
}
