"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { m0, m2, today } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import { cycleOf } from "@/lib/billing/periodic";
import { pickRateCard, type RatePick } from "@/lib/rates/pickRateCard";
import { commitments, onTrips, truckStanding, usualDriver } from "@/lib/trips/fleet";
import { placeName } from "@/lib/trips/timeline";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import type { SavedEstimate } from "@/lib/estimates/model";
import type { BoardTrip, BootstrapPayload, RateCard } from "@/lib/types";

// The Board's New trip pop-up: the job (customer, route, crossing, cargo,
// freight, the customer's reference), its truck or trucks -- the same job on
// several trucks makes one trip each -- and papers. Beside it, what's being
// created: the Estimator's expected costs and margin, how it will be
// billed, and any overdue invoices the customer has. It can start from an
// earlier trip. POST /api/trips creates them together.

const MAX_TRUCKS = 20;

type Rig = { truckId: string; driverId: string; driverAuto: boolean; containerNo: string; sealNo: string };
const emptyRig = (): Rig => ({ truckId: "", driverId: "", driverAuto: false, containerNo: "", sealNo: "" });

export function NewTripDialog({
  data,
  onClose,
  onCreated,
  onAdded,
}: {
  data: BootstrapPayload;
  onClose: () => void;
  // The trip (the first, for several) to open once they're made.
  onCreated: (tripId: string) => void;
  // "Create and add another": saved, and the pop-up stays open for the next job.
  onAdded: () => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const timeZone = useCompanyTimeZone();
  const companyToday = today(timeZone);
  const [startFrom, setStartFrom] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [routeId, setRouteId] = useState("");
  const [borderPathId, setBorderPathId] = useState("");
  const [commodity, setCommodity] = useState("");
  const [tonnage, setTonnage] = useState("");
  const [volumeCbm, setVolumeCbm] = useState("");
  const [revenue, setRevenue] = useState("");
  // Where the freight figure came from. A rate card's price is kept in
  // step with the form and cleared once no card applies; a price someone
  // typed (or copied from an earlier trip) is never replaced.
  const [revenueFrom, setRevenueFrom] = useState<"rate" | "typed" | null>(null);
  const [customerRef, setCustomerRef] = useState("");
  const [count, setCount] = useState(1);
  const [rigs, setRigs] = useState<Rig[]>([emptyRig()]);
  const [loadDate, setLoadDate] = useState(companyToday);
  const [eta, setEta] = useState("");
  // An ETA someone typed isn't replaced when the route or load date changes.
  const [etaTyped, setEtaTyped] = useState(false);
  const [agentName, setAgentName] = useState("");
  const [agentTyped, setAgentTyped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  // Trips made with "Create and add another", for the note at the top.
  const [added, setAdded] = useState<string[]>([]);
  const estimates = useEstimates();
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    return () => { if (d.open) d.close(); };
  }, []);

  useEffect(() => {
    if (error) bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [error]);

  const busy = commitments(data.board);
  const inputs: RateInputs = { customerId, routeId, tonnage, volumeCbm, commodity, loadDate };
  const rate = rateFor(data.rateCards, inputs, companyToday);
  const fields = { customerId, routeId, tonnage, volumeCbm, revenue, loadDate, eta };
  const fieldErrors = tried ? checkNewTrip(fields) : {};
  const rigErrors = tried ? checkRigs(rigs, data) : {};
  const customer = data.customers.find((c) => c.id === customerId) ?? null;
  const route = data.routes.find((r) => r.id === routeId) ?? null;
  const pathsForRoute = data.routeBorderPaths.filter((p) => p.route_id === routeId);
  const chosenPath = data.routeBorderPaths.find((p) => p.id === borderPathId) ?? null;
  const borders = chosenPath?.borders ?? route?.borders ?? [];
  const freight = Number(revenue);
  const hasFreight = revenue.trim() !== "" && Number.isFinite(freight) && freight > 0;
  const estimate = typeof estimates === "object" ? estimates.find((e) => e.routeId === routeId) ?? null : null;
  const chosen = rigs.filter((r) => r.truckId);

  const touch = () => setTouched(true);

  // Called with whichever field just changed. Keeps a rate-card price in
  // step, and clears it once no card prices this trip any more, so a
  // figure from a previous customer or route can't be saved by mistake.
  function reprice(changed: Partial<RateInputs>, from = revenueFrom) {
    const next = { ...inputs, ...changed };
    const r = rateFor(data.rateCards, next, companyToday);
    if (r?.card?.commodity && !next.commodity.trim()) setCommodity(r.card.commodity.trim());
    if (from === "typed") return;
    if (r?.price != null) {
      setRevenue(r.price.toFixed(2));
      setRevenueFrom("rate");
    } else if (from === "rate") {
      setRevenue("");
      setRevenueFrom(null);
    }
  }

  function applyEta(route: string, load: string) {
    if (etaTyped) return;
    const r = data.routes.find((x) => x.id === route);
    setEta(r?.target_days && load ? addDays(load, r.target_days) : "");
  }

  // The agent last used on a route, unless one was typed.
  function applyAgent(route: string) {
    if (agentTyped) return;
    setAgentName(lastAgent(data.board, route) ?? "");
  }

  function chooseRoute(id: string) {
    touch();
    setRouteId(id);
    setBorderPathId("");
    reprice({ routeId: id });
    applyEta(id, loadDate);
    applyAgent(id);
  }

  // Starts from an earlier trip: the same customer, route and crossing,
  // cargo, freight and agent. Trucks, dates, papers and the customer's
  // reference are this job's own.
  function copyFrom(tripId: string) {
    setStartFrom(tripId);
    const t = data.board.find((x) => x.trip_id === tripId);
    if (!t) return;
    touch();
    setCustomerId(t.customer_id);
    setRouteId(t.route_id);
    setBorderPathId(data.routeBorderPaths.find((p) => p.route_id === t.route_id && JSON.stringify(p.borders) === JSON.stringify(t.borders))?.id ?? "");
    setCommodity(t.commodity ?? "");
    setTonnage(t.tonnage != null ? String(t.tonnage) : "");
    setVolumeCbm(t.volume_cbm != null ? String(t.volume_cbm) : "");
    setRevenue(Number(t.revenue_usd).toFixed(2));
    setRevenueFrom("typed");
    setAgentName(t.agent_name ?? "");
    setAgentTyped(!!t.agent_name);
    applyEta(t.route_id, loadDate);
  }

  function setTrucks(n: number) {
    const next = Math.max(1, Math.min(MAX_TRUCKS, n));
    touch();
    setCount(next);
    setRigs((rs) => (next > rs.length ? [...rs, ...Array.from({ length: next - rs.length }, emptyRig)] : rs.slice(0, next)));
  }

  // A truck card: picks it (with its usual driver) or puts it back. With
  // one truck it replaces the one chosen; with several it takes the next
  // free place.
  function pickTruck(truckId: string) {
    touch();
    setRigs((rs) => {
      const at = rs.findIndex((r) => r.truckId === truckId);
      if (at >= 0) return rs.map((r, i) => (i === at ? { ...r, truckId: "", ...(r.driverAuto ? { driverId: "", driverAuto: false } : {}) } : r));
      const slot = count === 1 ? 0 : rs.findIndex((r) => !r.truckId);
      if (slot < 0) return rs;
      const usual = usualDriver(data, truckId);
      const takenDrivers = new Set(rs.map((r, i) => (i === slot ? "" : r.driverId)).filter(Boolean));
      return rs.map((r, i) => {
        if (i !== slot) return r;
        if (r.driverId && !r.driverAuto) return { ...r, truckId };
        const driver = usual && !takenDrivers.has(usual) ? usual : "";
        return { ...r, truckId, driverId: driver, driverAuto: !!driver };
      });
    });
  }

  const setRig = (i: number, patch: Partial<Rig>) => { touch(); setRigs((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))); };

  function requestClose() {
    if (saving) return;
    if (touched) setConfirmClose(true);
    else onClose();
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const another = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "another";
    setTried(true);
    setConfirmClose(false);
    const errors = checkNewTrip(fields);
    const first = (Object.keys(NEW_TRIP_FIELD_IDS) as (keyof NewTripErrors)[]).find((k) => errors[k]);
    if (first) {
      const el = document.getElementById(NEW_TRIP_FIELD_IDS[first]);
      el?.focus();
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    const rigProblem = Object.keys(checkRigs(rigs, data))[0];
    if (rigProblem) {
      document.getElementById(`ntDriver${rigProblem}`)?.focus();
      return;
    }

    setSaving(true);
    setError(null);
    const res = await fetch("/api/trips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId,
        routeId,
        revenue: freight,
        commodity: commodity.trim() || null,
        tonnage: tonnage.trim() ? Number(tonnage) : null,
        volumeCbm: volumeCbm.trim() ? Number(volumeCbm) : null,
        loadDate: loadDate || null,
        eta: eta || null,
        borders: chosenPath ? chosenPath.borders : null,
        agentName: agentName.trim() || null,
        customerRef: customerRef.trim() || null,
        rigs: rigs.map((r) => ({
          truckId: r.truckId || null,
          driverId: r.driverId || null,
          containerNo: r.containerNo.trim() || null,
          sealNo: r.sealNo.trim() || null,
        })),
      }),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return setError("Couldn't create it: " + (body.error || res.statusText));
    const made: { id: string; tripNo: string }[] = body.trips ?? [{ id: body.id, tripNo: body.tripNo }];
    toast.success(made.length === 1 ? `${made[0].tripNo} created` : `${made.length} trips created: ${made.map((t) => t.tripNo).join(", ")}`);
    if (!another) return onCreated(made[0].id);

    // Same job, next trucks: the customer, route, cargo, price, reference
    // and dates stay; the trucks and their papers are cleared.
    setAdded((a) => [...a, ...made.map((t) => t.tripNo)]);
    setRigs(Array.from({ length: count }, emptyRig));
    setTried(false);
    setTouched(false);
    // Refreshes the Board, so the trucks just used show as on their trips.
    await onAdded();
  }

  const activeCustomers = data.customers.filter((c) => c.is_active !== false);
  const activeRoutes = data.routes.filter((r) => r.is_active !== false);
  const invalid = (k: keyof NewTripErrors) => (fieldErrors[k] ? { "aria-invalid": true, "aria-describedby": `${NEW_TRIP_FIELD_IDS[k]}-err` } : {});
  const fieldError = (k: keyof NewTripErrors) =>
    fieldErrors[k] ? <div className="field-err" id={`${NEW_TRIP_FIELD_IDS[k]}-err`}>{fieldErrors[k]}</div> : null;
  const required = <span className="req" aria-hidden="true"> *</span>;
  const status = chosen.length && chosen.every((r) => r.driverId)
    ? count === chosen.length ? "Allocated" : "Allocated and Planned"
    : chosen.some((r) => r.driverId) ? "Allocated and Planned" : "Planned";
  const tripsWord = count === 1 ? "trip" : `${count} trips`;

  return (
    <dialog
      ref={ref}
      className="rec-dialog nt-dialog"
      aria-labelledby={titleId}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); requestClose(); } }}
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      onClose={() => { if (!ref.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
    >
      <form className="rec-form" onSubmit={handleSubmit} noValidate>
        <div className="rec-head nt-head">
          <div style={{ minWidth: 0 }}>
            <div className="rec-kicker">Board</div>
            <h2 id={titleId} className="rec-title">New trip</h2>
          </div>
          <div className="nt-from">
            <label htmlFor="ntFrom">Start from</label>
            <select id="ntFrom" value={startFrom} onChange={(e) => (e.target.value ? copyFrom(e.target.value) : setStartFrom(""))}>
              <option value="">Blank</option>
              {recentTrips(data.board).map((t) => (
                <option key={t.trip_id} value={t.trip_id}>
                  Copy {t.trip_no} · {t.customer} · {t.origin} → {t.destination}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="rec-close" aria-label="Close" onClick={requestClose}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        <div className="nt-body" ref={bodyRef}>
          <div className="nt-main">
            {error ? <div className="note bad">{error}</div> : null}
            {added.length ? <div className="note good">Created {added.join(", ")}. Choose the next trucks, or close.</div> : null}

            <section className="nt-sec" aria-labelledby="nt-job">
              <h3 id="nt-job">1 · The job</h3>
              <div className="nt-grid two">
                <div className="field">
                  <label htmlFor="nCust">Customer{required}</label>
                  <select
                    id="nCust"
                    aria-required="true"
                    {...invalid("customer")}
                    value={customerId}
                    onChange={(e) => { touch(); setCustomerId(e.target.value); reprice({ customerId: e.target.value }); }}
                  >
                    <option value="">—</option>
                    {activeCustomers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {fieldError("customer")}
                </div>
                <div className="field">
                  <label htmlFor="nRoute">Route{required}</label>
                  <select id="nRoute" aria-required="true" {...invalid("route")} value={routeId} onChange={(e) => chooseRoute(e.target.value)}>
                    <option value="">—</option>
                    {activeRoutes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                  {route ? (
                    <div className="hint">
                      {[route.distance_km ? `${Number(route.distance_km).toLocaleString("en-GB")} km` : null, route.target_days ? `usually ${route.target_days} days` : null].filter(Boolean).join(" · ")}
                    </div>
                  ) : null}
                  {fieldError("route")}
                </div>
              </div>
              {pathsForRoute.length ? (
                <fieldset className="nt-paths">
                  <legend>Border crossing</legend>
                  <div className="rec-choice">
                    <label className={!borderPathId ? "on" : undefined}>
                      <input type="radio" name="ntPath" checked={!borderPathId} onChange={() => { touch(); setBorderPathId(""); }} />
                      {(route?.borders ?? []).map(placeName).join(" → ") || "The route's own"} (usual)
                    </label>
                    {pathsForRoute.map((p) => (
                      <label key={p.id} className={borderPathId === p.id ? "on" : undefined}>
                        <input type="radio" name="ntPath" checked={borderPathId === p.id} onChange={() => { touch(); setBorderPathId(p.id); }} />
                        {p.borders.map(placeName).join(" → ")}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
              <div className="nt-grid cargo">
                <div className="field">
                  <label htmlFor="nComm">Cargo</label>
                  <input id="nComm" type="text" placeholder="e.g. copper cathodes" value={commodity} onChange={(e) => { touch(); setCommodity(e.target.value); reprice({ commodity: e.target.value }); }} />
                </div>
                <div className="field">
                  <label htmlFor="nTon">Tonnes{count > 1 ? " per truck" : ""}</label>
                  <input id="nTon" type="number" step="0.001" min="0" inputMode="decimal" {...invalid("tonnage")} value={tonnage} onChange={(e) => { touch(); setTonnage(e.target.value); reprice({ tonnage: e.target.value }); }} />
                  {fieldError("tonnage")}
                </div>
                <div className="field">
                  <label htmlFor="nVol">Volume (m³)</label>
                  <input id="nVol" type="number" step="0.001" min="0" inputMode="decimal" {...invalid("volume")} value={volumeCbm} onChange={(e) => { touch(); setVolumeCbm(e.target.value); reprice({ volumeCbm: e.target.value }); }} />
                  {fieldError("volume")}
                </div>
              </div>
              <div className="nt-grid two">
                <div className="field">
                  <label htmlFor="nRev">Freight (USD){count > 1 ? " per truck" : ""}{required}</label>
                  <input
                    id="nRev"
                    type="number"
                    step="0.01"
                    min="0"
                    inputMode="decimal"
                    aria-required="true"
                    {...invalid("revenue")}
                    value={revenue}
                    onChange={(e) => { touch(); setRevenue(e.target.value); setRevenueFrom(e.target.value.trim() ? "typed" : null); }}
                  />
                  {fieldError("revenue")}
                  <RateHint
                    rate={rate}
                    revenue={revenue}
                    revenueFrom={revenueFrom}
                    commodity={commodity}
                    onDate={loadDate || companyToday}
                    onUsePrice={() => { if (rate?.price == null) return; setRevenue(rate.price.toFixed(2)); setRevenueFrom("rate"); }}
                    onChooseCommodity={(c) => { setCommodity(c); reprice({ commodity: c }); }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="nRef">Customer&apos;s reference</label>
                  <input id="nRef" type="text" maxLength={80} placeholder="Their PO, booking or BL number" value={customerRef} onChange={(e) => { touch(); setCustomerRef(e.target.value); }} />
                  <div className="hint">Prints on the invoice.</div>
                </div>
              </div>
            </section>

            <section className="nt-sec" aria-labelledby="nt-trucks">
              <div className="nt-sec-head">
                <h3 id="nt-trucks">2 · {count === 1 ? "Truck and driver" : "Trucks and drivers"}</h3>
                <div className="nt-count" role="group" aria-label="How many trucks">
                  <span>Trucks on this job</span>
                  <button type="button" aria-label="One truck fewer" disabled={count <= 1} onClick={() => setTrucks(count - 1)}>−</button>
                  <output aria-live="polite">{count}</output>
                  <button type="button" aria-label="One truck more" disabled={count >= MAX_TRUCKS} onClick={() => setTrucks(count + 1)}>+</button>
                </div>
              </div>
              <p className="nt-note">
                {count === 1
                  ? "Free trucks first. You can leave it for later and allocate on the Board."
                  : `Pick up to ${count} trucks; each makes its own trip. Places left empty are saved as Planned, to allocate on the Board.`}
              </p>
              <TruckCards data={data} busy={busy} rigs={rigs} full={count > 1 && chosen.length >= count} todayIso={companyToday} onPick={pickTruck} />
              <div className="nt-rigs">
                {rigs.map((r, i) => (
                  <RigRow
                    key={i}
                    i={i}
                    many={count > 1}
                    rig={r}
                    data={data}
                    busy={busy}
                    error={rigErrors[i] ?? null}
                    onChange={(patch) => setRig(i, patch)}
                    onRemove={() => pickTruck(r.truckId)}
                  />
                ))}
              </div>
              <div className="nt-grid two">
                <div className="field">
                  <label htmlFor="nLoad">Planned loading</label>
                  <input id="nLoad" type="date" value={loadDate} onChange={(e) => { touch(); setLoadDate(e.target.value); reprice({ loadDate: e.target.value }); applyEta(routeId, e.target.value); }} />
                </div>
                <div className="field">
                  <label htmlFor="nEta">Expected delivery</label>
                  <input id="nEta" type="date" {...invalid("eta")} value={eta} onChange={(e) => { touch(); setEta(e.target.value); setEtaTyped(!!e.target.value); }} />
                  {fieldError("eta") ?? (!etaTyped && route?.target_days && eta ? <div className="hint">From the route&apos;s usual {route.target_days} days. Change it if you know better.</div> : null)}
                </div>
              </div>
            </section>

            <section className="nt-sec" aria-labelledby="nt-papers">
              <h3 id="nt-papers">3 · Agent <span className="nt-opt">optional, can be added later</span></h3>
              <div className="nt-grid two">
                <div className="field">
                  <label htmlFor="nAgent">Clearing or booking agent</label>
                  <input id="nAgent" type="text" value={agentName} onChange={(e) => { touch(); setAgentName(e.target.value); setAgentTyped(!!e.target.value.trim()); }} />
                  {!agentTyped && agentName ? <div className="hint">Last used on this route.</div> : null}
                </div>
              </div>
            </section>
          </div>

          <aside className="nt-side" aria-label="What you're creating">
            <div className="rec-kicker">What you&apos;re creating</div>
            <div className="nt-what">
              <div className="nt-what-route">{route ? `${route.origin ?? "?"} → ${route.destination ?? "?"}` : "Choose a route"}</div>
              {borders.length ? <div className="bt-sub">via {borders.map(placeName).join(", ")}</div> : null}
              <div className="bt-sub">
                {count === 1
                  ? chosen[0] ? truckLabel(data, chosen[0]) : "No truck yet"
                  : `${count} trucks${chosen.length ? `, ${chosen.length} chosen` : ""}`}
              </div>
              {loadDate ? <div className="bt-sub">Load {dayLabel(loadDate, false)}{eta ? ` → deliver about ${dayLabel(eta, false)}` : ""}</div> : null}
            </div>
            <Money freight={hasFreight ? freight : null} count={count} estimate={estimate} loading={estimates === "loading"} />
            {customer && hasFreight ? <Billing data={data} customerId={customer.id} freight={freight} /> : null}
            {customer ? <Overdue data={data} customer={customer.name} /> : null}
          </aside>
        </div>

        <div className="rec-foot">
          {confirmClose ? (
            <>
              <span className="rec-warn" role="alert">Close without creating the {tripsWord}?</span>
              <div className="rec-btns">
                <button type="button" className="rec-btn" onClick={() => setConfirmClose(false)}>Keep editing</button>
                <button type="button" className="rec-btn bad" onClick={onClose}>Discard</button>
              </div>
            </>
          ) : (
            <>
              <span className="nt-status">{count === 1 ? "Saves as" : `${count} trips, saved as`} <b>{status}</b></span>
              <div className="rec-btns">
                <button type="button" className="rec-btn" onClick={requestClose} disabled={saving}>{added.length && !touched ? "Done" : "Cancel"}</button>
                <button type="submit" name="another" className="rec-btn" disabled={saving}>Create and add another</button>
                <button type="submit" name="create" className="rec-btn main" disabled={saving}>
                  {saving ? "Creating…" : count === 1 ? "Create trip" : `Create ${count} trips`}
                </button>
              </div>
            </>
          )}
        </div>
      </form>
    </dialog>
  );
}

// Trucks as cards: free first, then those on a trip, soonest back first.
// A truck on a trip can still be booked for its next job.
function TruckCards({
  data,
  busy,
  rigs,
  full,
  todayIso,
  onPick,
}: {
  data: BootstrapPayload;
  busy: ReturnType<typeof commitments>;
  rigs: Rig[];
  full: boolean;
  todayIso: string;
  onPick: (truckId: string) => void;
}) {
  const picked = new Set(rigs.map((r) => r.truckId).filter(Boolean));
  const trucks = data.trucks
    .filter((t) => t.is_active !== false)
    .map((t) => ({ t, s: truckStanding(t.id, busy) }))
    .sort((a, b) => {
      if (a.s.kind !== b.s.kind) return a.s.kind === "free" ? -1 : 1;
      const fa = a.s.kind === "busy" ? a.s.freeAround ?? "9999" : "";
      const fb = b.s.kind === "busy" ? b.s.freeAround ?? "9999" : "";
      return fa.localeCompare(fb) || a.t.fleet_no.localeCompare(b.t.fleet_no, undefined, { numeric: true });
    });
  if (!trucks.length) return <p className="nt-note">No trucks yet. Add them in Admin → Fleet.</p>;
  return (
    <ul className="nt-trucks">
      {trucks.map(({ t, s }) => {
        const on = picked.has(t.id);
        const driver = usualDriver(data, t.id);
        const name = driver ? data.drivers.find((d) => d.id === driver)?.full_name : null;
        return (
          <li key={t.id}>
            <button
              type="button"
              className={"nt-truck" + (on ? " on" : "") + (s.kind === "busy" ? " busy" : "")}
              aria-pressed={on}
              disabled={!on && full}
              onClick={() => onPick(t.id)}
            >
              <span className="nt-tick" aria-hidden="true" />
              <span className="nt-truck-main">
                <span className="nt-truck-name">{t.fleet_no}{t.horse_reg ? ` · ${t.horse_reg}` : ""}</span>
                <span className="bt-sub">
                  {s.kind === "busy"
                    ? `On ${s.trips.map((x) => x.trip_no).join(", ")}${s.trips[0].last_border && s.trips[0].status === "at_border" ? `, at ${placeName(s.trips[0].last_border)}` : ""}`
                    : [t.trailer_reg ? `Trailer ${t.trailer_reg}` : null, name ? `${name} (usual driver)` : null].filter(Boolean).join(" · ") || "—"}
                </span>
              </span>
              <span className={"pill " + (s.kind === "free" ? "good" : "warn")}>
                {s.kind === "free"
                  ? "Free"
                  : !s.freeAround
                    ? "On a trip"
                    : s.freeAround < todayIso
                      ? `Was due ${dayLabel(s.freeAround, false)}`
                      : `Delivers ~${dayLabel(s.freeAround, false)}`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// One truck's place on the job: its truck, driver and papers.
function RigRow({
  i,
  many,
  rig,
  data,
  busy,
  error,
  onChange,
  onRemove,
}: {
  i: number;
  many: boolean;
  rig: Rig;
  data: BootstrapPayload;
  busy: ReturnType<typeof commitments>;
  error: string | null;
  onChange: (patch: Partial<Rig>) => void;
  onRemove: () => void;
}) {
  const truck = data.trucks.find((t) => t.id === rig.truckId);
  const drivers = data.drivers.filter((d) => d.is_active !== false || d.id === rig.driverId);
  const driverBusy = rig.driverId ? busy.drivers.get(rig.driverId) : undefined;
  const truckBusy = rig.truckId ? busy.trucks.get(rig.truckId) : undefined;
  return (
    <div className={"nt-rig" + (rig.truckId ? "" : " empty")}>
      <div className="nt-rig-head">
        <span className="nt-rig-n">{many ? `Truck ${i + 1}` : "Truck"}</span>
        <span className="nt-rig-truck">{truck ? `${truck.fleet_no}${truck.horse_reg ? ` · ${truck.horse_reg}` : ""}` : "None yet: saved as Planned"}</span>
        {truck ? <button type="button" className="nt-rig-x" onClick={onRemove} aria-label={`Take ${truck.fleet_no} off this job`}>Remove</button> : null}
      </div>
      {truckBusy ? <div className="hint warn">Already on {onTrips(truckBusy)}.</div> : null}
      <div className="nt-grid rig">
        <div className="field">
          <label htmlFor={`ntDriver${i}`}>Driver</label>
          <select
            id={`ntDriver${i}`}
            value={rig.driverId}
            aria-invalid={error ? true : undefined}
            onChange={(e) => onChange({ driverId: e.target.value, driverAuto: false })}
          >
            <option value="">—</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.full_name}{busy.drivers.has(d.id) ? ` — on ${busy.drivers.get(d.id)!.map((x) => x.trip_no).join(", ")}` : ""}
              </option>
            ))}
          </select>
          {error ? <div className="field-err">{error}</div>
            : driverBusy ? <div className="hint warn">Already on {onTrips(driverBusy)}.</div>
            : rig.driverAuto && rig.driverId ? <div className="hint">This truck&apos;s usual driver.</div>
            : null}
        </div>
        <div className="field">
          <label htmlFor={`ntCont${i}`}>Container</label>
          <input id={`ntCont${i}`} type="text" value={rig.containerNo} onChange={(e) => onChange({ containerNo: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`ntSeal${i}`}>Seal</label>
          <input id={`ntSeal${i}`} type="text" value={rig.sealNo} onChange={(e) => onChange({ sealNo: e.target.value })} />
        </div>
      </div>
    </div>
  );
}

// Freight against the Estimator's expected costs for the route (the trip's
// own costs, without owning costs), and what that leaves.
function Money({ freight, count, estimate, loading }: { freight: number | null; count: number; estimate: SavedEstimate | null; loading: boolean }) {
  const cost = estimate?.totalUsd ?? null;
  const margin = freight != null && cost != null ? freight - cost : null;
  const pct = margin != null && freight ? Math.round((margin / freight) * 100) : null;
  const top = (estimate?.lines ?? []).slice().sort((a, b) => b.usd - a.usd);
  const shown = top.slice(0, 3);
  const rest = top.slice(3).reduce((s, l) => s + l.usd, 0);
  return (
    <div className="nt-money">
      <div className="nt-mrow"><span>Freight{count > 1 ? " per truck" : ""}</span><span className="bt-num">{freight != null ? m0(freight) : "—"}</span></div>
      <div className="nt-mrow">
        <span>Expected costs <span className="bt-sub">{estimate ? `(Estimator, ${estimate.routeTrips} trip${estimate.routeTrips === 1 ? "" : "s"})` : ""}</span></span>
        <span className="bt-num">{cost != null ? `≈ ${m0(cost)}` : loading ? "…" : "—"}</span>
      </div>
      <div className={"nt-mrow total" + (margin != null && margin < 0 ? " neg" : "")}>
        <span>Expected margin</span>
        <span className="bt-num">{margin != null ? `≈ ${m0(margin)}${pct != null ? ` · ${pct}%` : ""}` : "—"}</span>
      </div>
      {count > 1 && freight != null ? (
        <div className="nt-mrow">
          <span>For {count} trucks</span>
          <span className="bt-num">{m0(freight * count)}{margin != null ? ` · ≈ ${m0(margin * count)} left` : ""}</span>
        </div>
      ) : null}
      {shown.length ? (
        <p className="nt-mnote">
          {shown.map((l) => `${l.label} ≈ ${m0(l.usd)}`).join(" · ")}{rest > 0.5 ? ` · other ≈ ${m0(rest)}` : ""}. A guide only: the trip&apos;s real costs come from the Cost docket.
        </p>
      ) : !loading && freight != null && cost == null ? (
        <p className="nt-mnote">The Estimator has no figure for this route yet.</p>
      ) : null}
    </div>
  );
}

// How the trip will be invoiced, from the customer's billing and payment
// schedule (their own, else the company's).
function Billing({ data, customerId, freight }: { data: BootstrapPayload; customerId: string; freight: number }) {
  const customer = data.customers.find((c) => c.id === customerId)!;
  const cycle = cycleOf(customer.billing);
  const word = cycle === "biweekly" ? "bi-weekly" : "monthly";
  const steps = scheduleSplit(data, customerId, freight);
  let body: ReactNode;
  if (cycle && !customer.billing.endsWith("_advance")) {
    body = <>On {customer.name}&apos;s {word} invoice, for the period it&apos;s delivered in.</>;
  } else if (cycle) {
    const advance = steps.filter((s) => !s.requires_pod);
    body = advance.length
      ? <>{advance.map((s) => `${s.label} ${m2(s.amount)}`).join(", ")} invoiced on its own; the rest on the {word} invoice.</>
      : <>On {customer.name}&apos;s {word} invoice.</>;
  } else if (steps.length) {
    body = (
      <ul>
        {steps.map((s) => (
          <li key={s.seq}>{s.label}: {m2(s.amount)}{s.requires_pod ? ", once the POD is in" : ""}</li>
        ))}
      </ul>
    );
  } else {
    body = <>No payment schedule is set. Admin → Payment schedule.</>;
  }
  return (
    <div className="nt-box">
      <div className="rec-kicker">How it&apos;s billed</div>
      <div className="nt-box-body">{body}</div>
    </div>
  );
}

function Overdue({ data, customer }: { data: BootstrapPayload; customer: string }) {
  const late = data.ar.filter((i) => i.customer === customer && i.status !== "cancelled" && Number(i.outstanding) > 0.005 && Number(i.days_overdue) > 0);
  if (!late.length) return null;
  const byCur = new Map<string, number>();
  for (const i of late) byCur.set(i.currency, (byCur.get(i.currency) ?? 0) + Number(i.outstanding));
  const oldest = Math.max(...late.map((i) => Number(i.days_overdue)));
  return (
    <div className="nt-warn" role="note">
      {customer} has {[...byCur].map(([c, v]) => m2(v, c)).join(" and ")} overdue, the oldest {oldest} day{oldest === 1 ? "" : "s"}. <Link href="/billing?tab=customers">See in Billing</Link>
    </div>
  );
}

// The customer's schedule split over a trip's freight, the way invoices
// are raised: by the typed amounts when every step has one, else by share.
function scheduleSplit(data: BootstrapPayload, customerId: string, freight: number) {
  const own = data.paymentMilestones.filter((m) => m.customer_id === customerId);
  const rows = (own.length ? own : data.paymentMilestones.filter((m) => m.customer_id === null)).slice().sort((a, b) => a.seq - b.seq);
  const totalAmount = rows.reduce((s, m) => s + Number(m.amount ?? 0), 0);
  const byAmount = totalAmount > 0 && rows.every((m) => m.amount != null && Number(m.amount) > 0);
  let cumPct = 0;
  let cumAmount = 0;
  let before = 0;
  return rows.map((m) => {
    cumPct += Number(m.pct);
    cumAmount += Number(m.amount ?? 0);
    const upTo = Math.round((byAmount ? (freight * cumAmount) / totalAmount : (freight * cumPct) / 100) * 100) / 100;
    const amount = Math.round((upTo - before) * 100) / 100;
    before = upTo;
    return { seq: m.seq, label: m.label, amount, requires_pod: m.requires_pod };
  });
}

function truckLabel(data: BootstrapPayload, r: Rig) {
  const t = data.trucks.find((x) => x.id === r.truckId);
  const d = data.drivers.find((x) => x.id === r.driverId);
  return [t ? `${t.fleet_no}${t.horse_reg ? ` · ${t.horse_reg}` : ""}` : null, d?.full_name].filter(Boolean).join(" · ");
}

// Earlier trips to start from: the 40 most recent.
function recentTrips(board: BoardTrip[]) {
  return board
    .slice()
    .sort((a, b) => b.trip_no.localeCompare(a.trip_no, undefined, { numeric: true }))
    .slice(0, 40);
}

// The agent on the latest trip on a route that had one.
function lastAgent(board: BoardTrip[], routeId: string) {
  return board
    .filter((t) => t.route_id === routeId && t.agent_name?.trim())
    .sort((a, b) => b.trip_no.localeCompare(a.trip_no, undefined, { numeric: true }))[0]?.agent_name ?? null;
}

// The Estimator's latest figure for each route: read when the pop-up first
// opens, and kept for ten minutes so opening it again is instant (the
// estimates are worked out once a day).
const ESTIMATES_FOR_MS = 10 * 60 * 1000;
let estimatesCache: { at: number; estimates: SavedEstimate[] } | null = null;

function useEstimates(): SavedEstimate[] | "loading" | "error" {
  const [state, setState] = useState<SavedEstimate[] | "loading" | "error">(() =>
    estimatesCache && Date.now() - estimatesCache.at < ESTIMATES_FOR_MS ? estimatesCache.estimates : "loading",
  );
  const fresh = typeof state === "object";
  useEffect(() => {
    if (fresh) return;
    let current = true;
    fetch("/api/estimates")
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((body) => {
        const estimates = (body.estimates ?? []) as SavedEstimate[];
        estimatesCache = { at: Date.now(), estimates };
        if (current) setState(estimates);
      })
      .catch(() => { if (current) setState("error"); });
    return () => { current = false; };
  }, [fresh]);
  return state;
}

type NewTripErrors = Partial<Record<"customer" | "route" | "tonnage" | "volume" | "revenue" | "eta", string>>;
// In the order they appear, so the first one wrong is the one focused.
const NEW_TRIP_FIELD_IDS = { customer: "nCust", route: "nRoute", tonnage: "nTon", volume: "nVol", revenue: "nRev", eta: "nEta" } as const;

function checkNewTrip(f: { customerId: string; routeId: string; tonnage: string; volumeCbm: string; revenue: string; loadDate: string; eta: string }): NewTripErrors {
  const e: NewTripErrors = {};
  const quantity = (v: string) => !v.trim() || (Number.isFinite(Number(v)) && Number(v) >= 0);
  if (!f.customerId) e.customer = "Choose the customer.";
  if (!f.routeId) e.route = "Choose the route.";
  if (!quantity(f.tonnage)) e.tonnage = "Enter tonnes, 0 or more.";
  if (!quantity(f.volumeCbm)) e.volume = "Enter m³, 0 or more.";
  const rev = Number(f.revenue);
  if (!f.revenue.trim() || !Number.isFinite(rev) || rev <= 0) e.revenue = "Enter the agreed price.";
  if (f.eta && f.loadDate && f.eta < f.loadDate) e.eta = "Can't be before the planned load date.";
  return e;
}

// The same driver can't drive two trucks on one job.
function checkRigs(rigs: Rig[], data: BootstrapPayload): Record<number, string> {
  const out: Record<number, string> = {};
  const seen = new Map<string, number>();
  rigs.forEach((r, i) => {
    if (!r.driverId) return;
    if (seen.has(r.driverId)) {
      const name = data.drivers.find((d) => d.id === r.driverId)?.full_name ?? "This driver";
      out[i] = `${name} is already driving truck ${seen.get(r.driverId)! + 1}.`;
    } else {
      seen.set(r.driverId, i);
    }
  });
  return out;
}

const addDays = (day: string, n: number) => {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

type RateInputs = { customerId: string; routeId: string; tonnage: string; volumeCbm: string; commodity: string; loadDate: string };
type TripRate = (RatePick<RateCard> & { price: number | null; qty: number | null; needs: "tonnage" | "volume" | null }) | null;

// The rate card that prices the form as filled in, and its price -- null
// until a per-tonne or per-m³ card has the quantity it needs. Valid on
// the load date, so a rate change takes effect from its own start date.
function rateFor(cards: RateCard[], f: RateInputs, fallbackDate: string): TripRate {
  if (!f.customerId || !f.routeId) return null;
  const pick = pickRateCard(cards, { customerId: f.customerId, routeId: f.routeId, commodity: f.commodity, onDate: f.loadDate || fallbackDate });
  const card = pick.card;
  if (!card) return { ...pick, price: null, qty: null, needs: null };
  const qty = card.rate_basis === "per_tonne" ? parseFloat(f.tonnage) : card.rate_basis === "per_cbm" ? parseFloat(f.volumeCbm) : 1;
  if (!(Number.isFinite(qty) && qty > 0)) {
    return { ...pick, price: null, qty: null, needs: card.rate_basis === "per_tonne" ? "tonnage" : "volume" };
  }
  return { ...pick, price: Math.round(Number(card.rate_amount) * qty * 100) / 100, qty, needs: null };
}

function RateHint({
  rate,
  revenue,
  revenueFrom,
  commodity,
  onDate,
  onUsePrice,
  onChooseCommodity,
}: {
  rate: TripRate;
  revenue: string;
  revenueFrom: "rate" | "typed" | null;
  commodity: string;
  onDate: string;
  onUsePrice: () => void;
  onChooseCommodity: (commodity: string) => void;
}) {
  if (!rate) return null;
  const box = (kind: "good" | "warn", body: ReactNode) => <div className={"hint nt-rate " + kind}>{body}</div>;
  const choices = (buttons: ReactNode) => <div className="nt-rate-choices">{buttons}</div>;
  const card = rate.card;
  const until = card?.valid_to ? `, valid to ${dayLabel(card.valid_to)}` : "";

  if (!card) {
    if (rate.ambiguous) {
      return box("warn", <>
        This customer has a different rate for each cargo. Which is it?
        {choices(rate.commodities.map((c) => (
          <button key={c} type="button" className="chip" onClick={() => onChooseCommodity(c)}>{c}</button>
        )))}
      </>);
    }
    const typed = commodity.trim();
    return box("warn",
      typed && rate.commodities.length
        ? `No rate card for ${typed} on this route (rates on file for ${rate.commodities.join(", ")}). Enter the agreed price.`
        : rate.outOfDate
          ? `No rate card for this customer and route is valid on ${dayLabel(onDate)}. Enter the agreed price.`
          : "No rate card for this customer and route. Enter the agreed price.");
  }

  if (rate.needs) {
    return box("warn", `${m2(card.rate_amount)} per ${rate.needs === "tonnage" ? "tonne" : "m³"}${card.commodity ? " · " + card.commodity : ""}: enter the ${rate.needs === "tonnage" ? "tonnes" : "volume"} to work it out.`);
  }

  const unit = card.rate_basis === "per_tonne" ? "t" : "m³";
  const detail = (card.commodity ? " · " + card.commodity : "")
    + (card.rate_basis === "per_tonne" || card.rate_basis === "per_cbm" ? ` (${m2(card.rate_amount)} × ${rate.qty} ${unit})` : "");
  if (revenue.trim() && Number(revenue) === rate.price) {
    return box("good", `✓ ${revenueFrom === "typed" ? "Matches" : "From"} the rate card${detail}${until}`);
  }
  return box("warn", <>
    The rate card price is {m2(rate.price)}{detail}{until}.{revenueFrom === "typed" ? " Your price is kept." : ""}
    {choices(<button type="button" className="chip" onClick={onUsePrice}>Use {m2(rate.price)}</button>)}
  </>);
}
