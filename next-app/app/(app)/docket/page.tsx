"use client";

import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { Fragment, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { dayIn, durationLabel, m2, lab, today } from "@/lib/format";
import { prepareFile } from "@/lib/imagePrep";
import { saveCostDraft, loadCostDraft, clearCostDraft, type CostDraft } from "@/lib/costDraft";
import { LoadingRows, PageLoading } from "@/lib/components/Loading";
import { TripLedgerBody } from "@/lib/components/TripLedgerBody";
import type { PrintLang } from "@/lib/print/translations";
import type { AuditLogEntry, BootstrapPayload, BoardTrip, FxRate, TripAllocation, TripCharge, TripCost, TripDocument, TripEvent } from "@/lib/types";
import { ChargesTab } from "./charges";
import { costsByCategory, costsByDay, costsByLeg, type LegGroup } from "@/lib/trips/legs";
import { RecallPanel } from "./recall";
import { buildTripStatement } from "@/lib/tripStatement";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { CashAccountField, useCashAccountChoice } from "@/lib/components/CashAccountField";
import { RouteTrack } from "@/lib/components/RouteTrack";
import { MoneyStrip } from "@/lib/components/MoneyStrip";
import { STATUS_PILL } from "@/lib/trips/status";

// Who paid, for the costs that go in a cashbook account.
const CASHBOOK_PAYERS = ["office", "agent", "card"];

const PAID_BY_LABEL: Record<string, string> = {
  driver_float: "driver float",
  office: "paid by office",
  agent: "paid by agent",
  card: "paid by card",
};

const CATS = [
  "fuel", "driver_advance", "driver_allowance", "border_fees", "customs_duty",
  "clearing_agent", "tolls", "weighbridge", "permits", "escort", "demurrage",
  "detention", "repairs", "tyres", "police", "other",
];
const DOCTYPES = [
  "pod", "consignment_note", "cmr", "packing_list", "t1_transit", "customs_entry",
  "delivery_note", "weighbridge_ticket", "insurance", "permit", "other",
];

// A blank cost entry dated today where the company is.
const emptyDraft = (timeZone: string): CostDraft => ({ cat: CATS[0], amt: "", cur: "", when: today(timeZone), desc: "", loc: "", paid: "driver_float", ref: "", liters: "", pricePerLiter: "", emptyReturn: false });

// Mirrors lib/auth/permissions.ts's CAN_MANAGE_TRIPS/CAN_OVERRIDE_RECORDS --
// UI convenience only (hides actions a role can't use), the route handlers
// are the real check.
const CAN_MANAGE_TRIPS = ["owner", "admin", "ops"];
// lib/auth/permissions.ts's CAN_RECORD_CHARGES: extra charges, and the customer's OK.
const CAN_RECORD_CHARGES = ["owner", "admin", "ops", "finance"];
const CAN_OVERRIDE_RECORDS = ["owner", "admin"];

type CostView = "latest" | "day" | "route" | "category";
const COST_VIEW_KEY = "safi:docket-costs";
const COST_VIEWS: { key: CostView; label: string; title: string }[] = [
  { key: "latest", label: "Latest first", title: "Every cost and allocation as logged, newest first." },
  { key: "day", label: "By day", title: "The trip's costs under the day each was paid, oldest first, with a total for each day." },
  { key: "route", label: "By route", title: "The trip's costs under each stretch of road and each border, in route order, with a total for each." },
  { key: "category", label: "By category", title: "The trip's costs under each type (fuel, border fees, …), the biggest first, with a total and share for each." },
];

// "Thu 20 Nov 2026" and "Thu 20 Nov", from YYYY-MM-DD.
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
};
const longDay = (iso: string) => `${shortDay(iso)} ${iso.slice(0, 4)}`;
const shareOf = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}% of costs` : "");

// The route view: each stretch of road and each border in route order,
// with when the truck was there, its costs and their total; the drive back
// and anything not placed after.
function RouteGroups({ groups, total, timeZone, costRow }: { groups: LegGroup[]; total: number; timeZone: string; costRow: (c: TripCost) => ReactNode }) {
  const day = dayIn(timeZone);
  const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  const when = (g: LegGroup) => {
    const l = g.leg;
    if (l.kind === "border") {
      if (!l.arrivedAt) return "No border times logged";
      const a = day(l.arrivedAt);
      const c = l.clearedAt ? day(l.clearedAt) : null;
      const span = c && c !== a ? `${shortDay(a)} ${clock(l.arrivedAt)} → ${shortDay(c)} ${clock(l.clearedAt!)}` : `${shortDay(a)} ${clock(l.arrivedAt)}${l.clearedAt && l.clearedAt !== l.arrivedAt ? ` → ${clock(l.clearedAt)}` : ""}`;
      const waited = l.clearedAt && l.clearedAt !== l.arrivedAt ? ` · ${durationLabel(new Date(l.clearedAt).getTime() - new Date(l.arrivedAt).getTime())} at the border` : "";
      return span + waited;
    }
    if (l.kind === "road") {
      if (l.fromDay && l.toDay) return l.fromDay === l.toDay ? shortDay(l.fromDay) : `${shortDay(l.fromDay)} → ${shortDay(l.toDay)}`;
      if (l.fromDay) return `from ${shortDay(l.fromDay)}`;
      return "";
    }
    if (l.kind === "unplaced") return "No border times logged where they'd be needed, and no place on the route named";
    return "";
  };
  return (
    <ul className="list">
      {groups.map((g) => (
        <Fragment key={g.leg.key}>
          <li className={"feed-group " + g.leg.kind + (g.costs.length ? "" : " none")}>
            <div>
              <b>{g.leg.title}</b>
              <span>{[when(g), g.costs.length ? `${g.costs.length} cost${g.costs.length === 1 ? "" : "s"}` : "no costs"].filter(Boolean).join(" · ")}</span>
            </div>
            <div className="feed-group-amt">
              <b>{g.costs.length ? m2(g.totalUsd) : "—"}</b>
              <span>{g.costs.length ? shareOf(g.totalUsd, total) : ""}</span>
            </div>
          </li>
          {g.costs.map((x) => costRow(x.cost))}
        </Fragment>
      ))}
    </ul>
  );
}

export default function DocketPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The company's data, shared with every page (lib/components/Bootstrap.tsx).
  const boot = useBootstrap();
  const { data } = boot;
  const loadBootstrap = async () => { await boot.refresh(); };
  // This trip's costs and documents couldn't be read.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tripId, setTripId] = useState<string | null>(null);
  const [costs, setCosts] = useState<TripCost[]>([]);
  const [allocations, setAllocations] = useState<TripAllocation[]>([]);
  const [documents, setDocuments] = useState<TripDocument[]>([]);
  // A link can open a trip's documents (?tab=docs: Billing's "Add POD") or
  // its extra charges (?tab=charges).
  const [tab, setTab] = useState<"costs" | "charges" | "docs">(() => {
    const t = searchParams.get("tab");
    return t === "docs" || t === "charges" ? t : "costs";
  });
  const [charges, setCharges] = useState<TripCharge[]>([]);
  // How the costs are listed: as logged (newest first), by day, or by
  // where on the route they were paid. Remembered in this browser.
  const [costView, setCostView] = useState<CostView>(() => {
    try {
      const saved = localStorage.getItem(COST_VIEW_KEY);
      return COST_VIEWS.some((v) => v.key === saved) ? (saved as CostView) : "latest";
    } catch {
      return "latest";
    }
  });
  // The open trip's history (its border times), for the route view.
  const [history, setHistory] = useState<{ tripId: string; events: TripEvent[] | null } | null>(null);
  const [sideMode, setSideMode] = useState<"cost" | "funds" | "recall">("cost");
  const timeZone = useCompanyTimeZone();
  const [draft, setDraft] = useState<CostDraft>(() => emptyDraft(timeZone));
  const [restoredNote, setRestoredNote] = useState(false);
  const [costFile, setCostFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [formNote, setFormNote] = useState<string | null>(null);
  const [editingCostId, setEditingCostId] = useState<string | null>(null);
  const [selectedCostIds, setSelectedCostIds] = useState<Set<string>>(new Set());
  // The ledger to print, laid out as the costs are shown (Show).
  const [printJob, setPrintJob] = useState<{ trip: BoardTrip; costs: TripCost[]; allocations: TripAllocation[]; lang: PrintLang; group?: "day" | "route" | "category"; events?: TripEvent[] } | null>(null);
  const [preparingPrint, setPreparingPrint] = useState(false);
  const [printLang, setPrintLang] = useState<PrintLang>("en");
  // Only money the company paid goes in a cashbook account; a driver-float
  // cost was already counted when the trip's funds were allocated.
  // The cost's currency: the one picked, else the one this trip's latest
  // cost was in, else USD. The dropdown always shows a real option, so it
  // and what gets saved can't disagree.
  const cur = draft.cur || costs[0]?.currency || "USD";
  // Optional for a trip cost: most come out of the trip's advance.
  const costAccount = useCashAccountChoice("out", cur, { optional: true });
  const costInCashbook = CASHBOOK_PAYERS.includes(draft.paid);

  useEffect(() => {
    if (printJob) window.print();
  }, [printJob]);

  // Print the ledger the way the costs are shown. By route needs the
  // trip's border times: the ones on screen, else read now.
  async function printLedger() {
    if (!trip || preparingPrint) return;
    const base = { trip, costs, allocations, lang: printLang };
    if (costView === "latest") return setPrintJob(base);
    if (costView === "day") return setPrintJob({ ...base, group: "day" });
    if (costView === "category") return setPrintJob({ ...base, group: "category" });
    let events = history?.tripId === trip.trip_id ? history.events : null;
    if (!events) {
      setPreparingPrint(true);
      const res = await fetch(`/api/trips/${trip.trip_id}/events`).catch(() => null);
      const body = res?.ok ? await res.json().catch(() => null) : null;
      setPreparingPrint(false);
      if (!body) {
        toast.error("Couldn't read the trip's border times to print it by route. Try again, or print it latest first.");
        return;
      }
      events = body.events ?? [];
    }
    setPrintJob({ ...base, group: "route", events: events ?? [] });
  }

  function pickCostView(v: CostView) {
    setCostView(v);
    try {
      localStorage.setItem(COST_VIEW_KEY, v);
    } catch {
      // not remembered; the choice still applies
    }
  }

  // The border times behind the route view, read once per trip when it's
  // shown. An answer for a trip no longer open is dropped.
  const historyFor = useRef<string | null>(null);
  useEffect(() => {
    if (costView !== "route" || !tripId || historyFor.current === tripId) return;
    historyFor.current = tripId;
    const id = tripId;
    const keep = (events: TripEvent[]) => { if (historyFor.current === id) setHistory({ tripId: id, events }); };
    fetch(`/api/trips/${id}/events`)
      .then((r) => (r.ok ? r.json() : { events: [] }))
      .then((b: { events?: TripEvent[] }) => keep(b.events ?? []))
      .catch(() => keep([]));
  }, [costView, tripId]);

  // Defaults to French for a DRC customer (country "CD") -- still just
  // a default, overridable with the EN/FR toggle before printing. Reset
  // when the trip changes, not each time the data is refreshed.
  const tripRow = data?.board.find((t) => t.trip_id === tripId);
  const tripCountry = data?.customers.find((c) => c.id === tripRow?.customer_id)?.country;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting the print-language default when the selected trip changes
    setPrintLang(tripCountry === "CD" ? "fr" : "en");
  }, [tripId, tripCountry]);

  // The trip shown: the one picked while it's still open, else the one in
  // the link (?trip=), else the newest open trip. Checked again whenever
  // the data changes, so a trip closed elsewhere gives way to another.
  useEffect(() => {
    if (!data) return;
    const open = data.board.filter((t) => !["closed", "cancelled" as string].includes(t.status));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- following the shared data as it changes
    setTripId((cur) => {
      if (cur && open.some((t) => t.trip_id === cur)) return cur;
      const wanted = searchParams.get("trip");
      if (wanted && open.some((t) => t.trip_id === wanted)) return wanted;
      return open.length ? open[0].trip_id : null;
    });
  }, [data, searchParams]);

  async function loadDetail(id: string) {
    const res = await fetch(`/api/trips/${id}/detail`);
    if (!res.ok) {
      setLoadError("Couldn't load this trip's costs/documents — try refreshing.");
      return;
    }
    const body = await res.json();
    setCosts(body.costs ?? []);
    setAllocations(body.allocations ?? []);
    setDocuments(body.documents ?? []);
    setCharges(body.charges ?? []);
    setSelectedCostIds(new Set());
  }


  useEffect(() => {
    if (!tripId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetching this trip's costs/documents when the selected trip changes
    loadDetail(tripId);
    const d = loadCostDraft(tripId);
    if (d) {
      // Spread over emptyDraft so a draft saved before liters/pricePerLiter
      // existed doesn't come back with those fields undefined.
      setDraft({ ...emptyDraft(timeZone), ...d });
      setRestoredNote(true);
    } else {
      setDraft(emptyDraft(timeZone));
      setRestoredNote(false);
    }
  }, [tripId, timeZone]);

  function updateDraft(patch: Partial<CostDraft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    if (tripId) saveCostDraft(tripId, next);
  }

  function updateFuelField(patch: Partial<Pick<CostDraft, "liters" | "pricePerLiter">>) {
    const liters = parseFloat(patch.liters ?? draft.liters);
    const price = parseFloat(patch.pricePerLiter ?? draft.pricePerLiter);
    const amt = Number.isFinite(liters) && liters > 0 && Number.isFinite(price) && price > 0
      ? (liters * price).toFixed(2)
      : draft.amt;
    updateDraft({ ...patch, amt });
  }

  if (!data) return <PageLoading kicker="Cost docket" figs={0} body="split" />;

  const open = data.board.filter((t) => !["closed", "cancelled"].includes(t.status));
  const trip = data.board.find((t) => t.trip_id === tripId) || null;

  // USD is always a valid entry currency (no conversion needed), whether
  // or not the org has ever bothered to add a redundant "1 USD = 1 USD"
  // row to fx_rates.
  const curOpts = Array.from(new Set([...data.fx.map((r) => r.currency), "USD"])).sort((a, b) => {
    const order = ["USD", "TZS", "ZMW", "CDF"];
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const fxRate = data.fx.find((r) => r.currency === cur);
  const rateToUsd = cur === "USD" ? 1 : fxRate?.rate_to_usd;
  const amtNum = parseFloat(draft.amt);
  const canWrite = CAN_MANAGE_TRIPS.includes(data.role);
  const canOverride = CAN_OVERRIDE_RECORDS.includes(data.role);
  // Costs and the money allocated to the trip in one list, newest first. On
  // the same day an allocation sits below that day's costs: it came first.
  const feed = [
    ...costs.map((c) => ({ kind: "cost" as const, date: c.incurred_on, cost: c })),
    ...allocations.map((a) => ({ kind: "allocation" as const, date: a.allocated_on, allocation: a })),
  ].sort((x, y) => y.date.localeCompare(x.date) || (x.kind === y.kind ? 0 : x.kind === "allocation" ? 1 : -1));

  async function handleSaveCost(e: FormEvent) {
    e.preventDefault();
    if (!tripId) return;
    setFormNote(null);
    if (!Number.isFinite(amtNum) || amtNum <= 0) {
      return setFormNote("Enter an amount greater than zero.");
    }
    if (rateToUsd === undefined) {
      return setFormNote(`No exchange rate on file for ${cur}.`);
    }

    setSaving(true);
    try {
      let receiptPath: string | null = null;
      if (costFile) {
        const ready = await prepareFile(costFile);
        const form = new FormData();
        form.append("file", ready);
        form.append("tripId", tripId);
        const uploadRes = await fetch("/api/storage/upload", { method: "POST", body: form });
        if (!uploadRes.ok) {
          const body = await uploadRes.json().catch(() => ({}));
          throw new Error(body.error || "upload failed");
        }
        receiptPath = (await uploadRes.json()).path;
      }

      const res = await fetch("/api/trip-costs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tripId,
          category: draft.cat,
          amount: amtNum,
          currency: cur,
          incurredOn: draft.when,
          description: draft.desc.trim() || null,
          location: draft.loc.trim() || null,
          paidBy: draft.paid,
          cashAccountId: costInCashbook ? costAccount.submitted : null,
          receiptRef: draft.ref.trim() || null,
          receiptPath,
          liters: draft.cat === "fuel" ? draft.liters || null : null,
          pricePerLiter: draft.cat === "fuel" ? draft.pricePerLiter || null : null,
          emptyReturn: draft.emptyReturn,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || res.statusText);
      }

      toast.success(`${m2(amtNum, cur)} → ${m2(amtNum * rateToUsd)}`);
      clearCostDraft(tripId);
      setDraft({ ...emptyDraft(timeZone), cat: draft.cat, cur: cur, when: draft.when, paid: draft.paid, emptyReturn: draft.emptyReturn });
      setCostFile(null);
      await loadDetail(tripId);
      await loadBootstrap();
    } catch (err) {
      setFormNote("Couldn't save: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteCost(id: string) {
    if (!confirm("Remove this cost entry?")) return;
    const res = await fetch(`/api/trip-costs/${id}`, { method: "DELETE" });
    if (res.ok && tripId) {
      toast.success("Cost entry removed");
      await loadDetail(tripId);
      await loadBootstrap();
    }
  }

  async function handleDeleteAllocation(id: string) {
    if (!confirm("Remove this allocation?")) return;
    const res = await fetch(`/api/trip-allocations/${id}`, { method: "DELETE" });
    if (res.ok && tripId) {
      toast.success("Allocation removed");
      await loadDetail(tripId);
    }
  }

  function toggleCostSelected(id: string) {
    setSelectedCostIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllCostsSelected() {
    setSelectedCostIds((cur) => (cur.size === costs.length ? new Set() : new Set(costs.map((c) => c.id))));
  }

  async function handleBulkDeleteCosts() {
    const ids = Array.from(selectedCostIds);
    if (!ids.length) return;
    if (!confirm(`Remove ${ids.length} cost ${ids.length === 1 ? "entry" : "entries"}?`)) return;
    const res = await fetch("/api/trip-costs/bulk", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (res.ok && tripId) {
      toast.success(`${ids.length} cost ${ids.length === 1 ? "entry" : "entries"} removed`);
      await loadDetail(tripId);
      await loadBootstrap();
    } else {
      const body = await res.json().catch(() => null);
      toast.error("Couldn't delete: " + (body?.error ?? "unknown error"));
    }
  }

  async function openFile(costId?: string, docId?: string) {
    const qs = costId ? `costId=${costId}` : `docId=${docId}`;
    const res = await fetch(`/api/storage/signed-url?${qs}`);
    if (!res.ok) return;
    const { url } = await res.json();
    window.open(url, "_blank", "noopener");
  }

  // One cost as it was paid -- what, where, in the currency paid -- and
  // what it came to in dollars. The same row in every view of the list.
  const costRow = (c: TripCost) => (
    <li key={c.id} className="feed-row">
      {canWrite ? (
        <input
          type="checkbox"
          checked={selectedCostIds.has(c.id)}
          onChange={() => toggleCostSelected(c.id)}
          aria-label={`Select ${lab(c.category)} on ${c.incurred_on}`}
        />
      ) : <span />}
      <div style={{ minWidth: 0 }}>
        <div className="feed-what">
          {lab(c.category).replace(/^./, (x) => x.toUpperCase())}{c.location ? " · " + c.location : ""}
          {c.is_empty_return ? <span className="pill violet">empty return</span> : null}
        </div>
        {c.description ? <div className="feed-desc">{c.description}</div> : null}
        <div className="r-mono">
          {c.incurred_on}{c.paid_by ? " · " + (PAID_BY_LABEL[c.paid_by] ?? lab(c.paid_by)) : ""}{c.receipt_ref ? " · " + c.receipt_ref : ""}
          {c.liters ? ` · ${c.liters} L @ ${c.price_per_liter}` : ""}
          {c.receipt_path ? <> · <a href="#" onClick={(e) => { e.preventDefault(); openFile(c.id); }}>receipt</a></> : null}
        </div>
      </div>
      <div className="feed-amt">
        {c.currency !== "USD" ? <span className="feed-native">{m2(c.amount, c.currency)} →</span> : null}
        <span className="feed-usd">{m2(c.amount_usd)}</span>
      </div>
      <div className="feed-acts">
        {canOverride ? <button className="x" style={{ color: "var(--stamp)" }} title="Edit this cost" onClick={() => setEditingCostId(c.id)}>✎</button> : null}
        {canWrite ? <button className="x" title="Delete this cost" onClick={() => handleDeleteCost(c.id)}>✕</button> : null}
      </div>
    </li>
  );
  const costsTotal = costs.reduce((s, c) => s + Number(c.amount_usd), 0);

  return (
    <>
      {bootstrapProblem(boot) || loadError ? <div className="note bad">{bootstrapProblem(boot) || loadError}</div> : null}
      <section className="ops-band" aria-label="Cost docket">
        <div className="ops-band-top">
          <div className="band-select-wrap">
            <label htmlFor="trip">Cost docket · trip</label>
            <select
              id="trip"
              className="band-select"
              value={tripId ?? ""}
              onChange={(e) => { setTripId(e.target.value); router.replace(`/docket?trip=${e.target.value}`, { scroll: false }); }}
            >
              {open.map((t) => (
                <option key={t.trip_id} value={t.trip_id}>{t.trip_no} — {t.customer} — {t.route}</option>
              ))}
            </select>
          </div>
          {trip ? (
            <div className="ops-actions">
              <button type="button" className={"chip" + (printLang === "en" ? " on" : "")} aria-pressed={printLang === "en"} onClick={() => setPrintLang("en")}>EN</button>
              <button type="button" className={"chip" + (printLang === "fr" ? " on" : "")} aria-pressed={printLang === "fr"} onClick={() => setPrintLang("fr")}>FR</button>
              <button type="button" className="act" disabled={preparingPrint} onClick={printLedger} title="Prints the costs as they're shown: latest first, by day or by route">{preparingPrint ? "Preparing…" : "Print ledger"}</button>
            </div>
          ) : null}
        </div>
        {trip ? (
          <div className="band-trip">
            <div style={{ minWidth: 0 }}>
              <div className="tc-top">
                <span className="tc-no">{trip.trip_no}</span>
                <span className={"pill " + (STATUS_PILL[trip.status] || "grey")}>{lab(trip.status)}</span>
                {trip.days_running ? (
                  <span className={"pill " + (trip.over_target ? "bad" : "grey")}>day {trip.days_running}{trip.target_days ? ` of ${trip.target_days}` : ""}</span>
                ) : null}
              </div>
              <h2 className="ops-title">{trip.customer}</h2>
              <div className="ops-sub">
                {trip.route}{trip.fleet_no ? " · " + trip.fleet_no : ""}{trip.driver ? " · " + trip.driver : ""}
              </div>
              <RouteTrack trip={trip} route={data.routes.find((r) => r.id === trip.route_id)} />
            </div>
            <MoneyStrip trip={trip} />
          </div>
        ) : null}
      </section>
      <div className="grid">
      <div className="panel">
        <div className="tabs">
          <button className={tab === "costs" ? "on" : ""} onClick={() => setTab("costs")}>
            Costs {costs.length ? <span className="c">({costs.length})</span> : null}
          </button>
          <button className={tab === "charges" ? "on" : ""} onClick={() => setTab("charges")}>
            Extra charges {charges.filter((c) => !c.agreed_at && !c.invoice_id).length ? <span className="badge">{charges.filter((c) => !c.agreed_at && !c.invoice_id).length}</span> : charges.length ? <span className="c">({charges.length})</span> : null}
          </button>
          <button className={tab === "docs" ? "on" : ""} onClick={() => setTab("docs")}>
            Documents {documents.filter((d) => d.status === "pending").length ? <span className="badge">{documents.filter((d) => d.status === "pending").length}</span> : null}
          </button>
        </div>
        {tab === "costs" ? (
          editingCostId ? (
            <EditCostForm
              cost={costs.find((c) => c.id === editingCostId)!}
              curOpts={curOpts}
              fx={data.fx}
              onSaved={async () => { setEditingCostId(null); if (tripId) { await loadDetail(tripId); await loadBootstrap(); } }}
              onCancel={() => setEditingCostId(null)}
            />
          ) : (
          <>
          {allocations.length ? <FundsSummary allocations={allocations} costs={costs} /> : null}
          {canWrite && costs.length ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 18px", borderBottom: "1px solid var(--rule-soft)" }}>
              <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, color: "var(--ink-soft)", cursor: "pointer" }}>
                <input type="checkbox" checked={selectedCostIds.size > 0 && selectedCostIds.size === costs.length} onChange={toggleAllCostsSelected} />
                Select all
              </label>
              {selectedCostIds.size ? (
                <button type="button" className="act bad" onClick={handleBulkDeleteCosts}>
                  Delete selected ({selectedCostIds.size})
                </button>
              ) : null}
            </div>
          ) : null}
          {costs.length ? (
            <div className="cost-views">
              <span className="r-min">Show</span>
              <div className="sort-chips" role="group" aria-label="Show costs">
                {COST_VIEWS.map((v) => (
                  <button key={v.key} type="button" title={v.title} className={"chip" + (costView === v.key ? " on" : "")} aria-pressed={costView === v.key} onClick={() => pickCostView(v.key)}>{v.label}</button>
                ))}
              </div>
            </div>
          ) : null}
          {costs.length && costView === "day" ? (
            <ul className="list">
              {costsByDay(costs).map((g) => (
                <Fragment key={g.day}>
                  <li className="feed-group">
                    <div>
                      <b>{longDay(g.day)}</b>
                      <span>{g.costs.length} cost{g.costs.length === 1 ? "" : "s"}</span>
                    </div>
                    <div className="feed-group-amt">
                      <b>{m2(g.totalUsd)}</b>
                      <span>{shareOf(g.totalUsd, costsTotal)}</span>
                    </div>
                  </li>
                  {g.costs.map(costRow)}
                </Fragment>
              ))}
            </ul>
          ) : costs.length && costView === "category" ? (
            <ul className="list">
              {costsByCategory(costs).map((g) => (
                <Fragment key={g.category}>
                  <li className="feed-group">
                    <div>
                      <b>{lab(g.category).replace(/^./, (x) => x.toUpperCase())}</b>
                      <span>
                        {g.costs.length} cost{g.costs.length === 1 ? "" : "s"}
                        {g.liters > 0 ? ` · ${g.liters.toLocaleString("en-US", { maximumFractionDigits: 0 })} L · ${m2(g.litersUsd / g.liters)} per litre` : ""}
                      </span>
                    </div>
                    <div className="feed-group-amt">
                      <b>{m2(g.totalUsd)}</b>
                      <span>{shareOf(g.totalUsd, costsTotal)}</span>
                    </div>
                  </li>
                  {g.costs.map(costRow)}
                </Fragment>
              ))}
            </ul>
          ) : costs.length && costView === "route" && trip ? (
            history?.tripId === tripId && history.events ? (
              <RouteGroups groups={costsByLeg(trip, costs, history.events, timeZone)} total={costsTotal} timeZone={timeZone} costRow={costRow} />
            ) : <LoadingRows rows={5} />
          ) : (
          <ul className="list">
            {feed.length ? feed.map((f) => f.kind === "allocation" ? (
              <li key={"a" + f.allocation.id} className="feed-row feed-alloc">
                <span />
                <div style={{ minWidth: 0 }}>
                  <div className="feed-what">Funds allocated <span className="pill violet">to the trip</span></div>
                  {f.allocation.description ? <div className="feed-desc">{f.allocation.description}</div> : null}
                  <div className="r-mono">{f.allocation.allocated_on}{f.allocation.reference ? " · " + f.allocation.reference : ""}</div>
                </div>
                <div className="feed-amt">
                  {f.allocation.currency !== "USD" ? <span className="feed-native">{m2(f.allocation.amount, f.allocation.currency)} →</span> : null}
                  <span className="feed-usd">{m2(f.allocation.amount_usd)}</span>
                </div>
                <div className="feed-acts">
                  {canWrite ? <button className="x" title="Remove this allocation" onClick={() => handleDeleteAllocation(f.allocation.id)}>✕</button> : null}
                </div>
              </li>
            ) : costRow(f.cost)) : <li className="empty">No costs recorded on this trip yet.</li>}
          </ul>
          )}
          {costs.length && costView !== "latest" ? (
            <div className="panel-body bar-note">
              {costView === "route"
                ? "Each cost goes where the place on it says (a border on the route, the loading point, the destination); otherwise by its date against the border times in the trip's history. On the day a truck reaches or clears a border, border fees, clearing, duty and permits count as at the border, anything else as on the road. "
                : ""}
              Funds allocated to the trip show under Latest first.
            </div>
          ) : null}
          {costs.length ? (
            <div className="feed-total">
              <span>{costs.length} cost{costs.length === 1 ? "" : "s"} logged</span>
              <b>{m2(costsTotal)}</b>
            </div>
          ) : null}
          </>
          )
        ) : tab === "charges" ? (
          <ChargesTab
            trip={trip}
            charges={charges}
            costs={costs}
            currencies={curOpts}
            canWrite={CAN_RECORD_CHARGES.includes(data.role)}
            onChanged={async () => { if (tripId) { await loadDetail(tripId); await loadBootstrap(); } }}
          />
        ) : (
          <DocsTab
            trip={trip}
            documents={documents}
            tripId={tripId}
            onOpen={(docId) => openFile(undefined, docId)}
            onChanged={async () => { if (tripId) { await loadDetail(tripId); await loadBootstrap(); } }}
            canWrite={canWrite}
          />
        )}
      </div>
      <div className="panel">
        {canWrite ? (
          <div className="tabs">
            <button type="button" className={sideMode === "cost" ? "on" : ""} onClick={() => setSideMode("cost")}>Record a cost</button>
            <button type="button" className={sideMode === "funds" ? "on" : ""} onClick={() => setSideMode("funds")}>Allocate funds</button>
            {trip ? <button type="button" className={sideMode === "recall" ? "on" : ""} onClick={() => setSideMode("recall")} title="An earlier trip's costs on the same route and border crossing, to change and add">From past trips</button> : null}
          </div>
        ) : (
          <div className="panel-head"><h2>Record a cost</h2></div>
        )}
        {!canWrite ? (
          <div className="empty">You have read-only access to this section.</div>
        ) : sideMode === "recall" && trip ? (
          <RecallPanel
            key={trip.trip_id}
            trip={trip}
            existing={costs}
            fx={data.fx}
            curOpts={curOpts}
            timeZone={timeZone}
            onSaved={async () => { if (tripId) { await loadDetail(tripId); await loadBootstrap(); } }}
          />
        ) : sideMode === "funds" ? (
          <AllocateFundsForm
            key={tripId ?? ""}
            tripId={tripId}
            curOpts={curOpts}
            fx={data.fx}
            onChanged={async () => { if (tripId) await loadDetail(tripId); }}
          />
        ) : (
        <form className="panel-body" onSubmit={handleSaveCost}>
          {formNote ? <div className="note bad">{formNote}</div> : null}
          {restoredNote ? <div className="note warn">Restored an unsaved draft from earlier — the receipt photo wasn&apos;t kept, re-attach it if needed.</div> : null}
          <div className="field">
            <label htmlFor="cat">Category</label>
            <select id="cat" value={draft.cat} onChange={(e) => updateDraft({ cat: e.target.value })}>
              {CATS.map((c) => <option key={c} value={c}>{lab(c).replace(/^./, (x) => x.toUpperCase())}</option>)}
            </select>
          </div>
          {draft.cat === "fuel" ? (
            <div className="row">
              <div className="field">
                <label htmlFor="liters">Liters</label>
                <input id="liters" type="number" step="0.01" min="0" placeholder="0.00" inputMode="decimal" value={draft.liters} onChange={(e) => updateFuelField({ liters: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="pricePerLiter">Price per liter</label>
                <input id="pricePerLiter" type="number" step="0.0001" min="0" placeholder="0.00" inputMode="decimal" value={draft.pricePerLiter} onChange={(e) => updateFuelField({ pricePerLiter: e.target.value })} />
              </div>
            </div>
          ) : null}
          <div className="row">
            <div className="field">
              <label htmlFor="amt">Amount</label>
              <input id="amt" type="number" step="0.01" min="0" placeholder="0.00" inputMode="decimal" value={draft.amt} onChange={(e) => updateDraft({ amt: e.target.value })} />
              {draft.cat === "fuel" && draft.liters && draft.pricePerLiter ? (
                <div className="hint">Auto-filled from liters × price — edit directly to override.</div>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="cur">Currency</label>
              <select id="cur" value={cur} onChange={(e) => updateDraft({ cur: e.target.value })}>
                {curOpts.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="when">Date</label>
            <input id="when" type="date" value={draft.when} onChange={(e) => updateDraft({ when: e.target.value })} />
          </div>
          <div className={"stamp" + (Number.isFinite(amtNum) && amtNum > 0 ? " live" : "")}>
            <span className="native">{Number.isFinite(amtNum) && amtNum > 0 ? m2(amtNum, cur) : "—"}</span>
            <span className="arrow">→</span>
            <span className={"usd" + (Number.isFinite(amtNum) && amtNum > 0 ? "" : " idle")}>
              {Number.isFinite(amtNum) && amtNum > 0 && rateToUsd !== undefined ? m2(amtNum * rateToUsd) : "USD 0.00"}
            </span>
            <span className="rate">
              {cur === "USD"
                ? "Recorded directly in USD — no conversion needed."
                : fxRate
                  ? <>Rate on file <b>1 {cur} = {Number(fxRate.rate_to_usd).toFixed(8)} USD</b> · dated {fxRate.effective_on} · frozen onto this entry</>
                  : `No rate on file for ${cur}.`}
            </span>
          </div>
          <div className="field">
            <label htmlFor="desc">Description</label>
            <input id="desc" type="text" placeholder="e.g. Tunduma crossing charges" value={draft.desc} onChange={(e) => updateDraft({ desc: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="loc">Location</label>
            <input id="loc" type="text" placeholder="Nakonde" value={draft.loc} onChange={(e) => updateDraft({ loc: e.target.value })} />
          </div>
          <div className="check" style={{ marginBottom: 13 }}>
            <input type="checkbox" id="emptyReturn" checked={draft.emptyReturn} onChange={(e) => updateDraft({ emptyReturn: e.target.checked })} />
            <label htmlFor="emptyReturn">Empty return leg — truck is coming back with no cargo</label>
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="paid">Paid by</label>
              <select id="paid" value={draft.paid} onChange={(e) => updateDraft({ paid: e.target.value })}>
                <option value="driver_float">Driver float</option>
                <option value="office">Office</option>
                <option value="agent">Agent</option>
                <option value="card">Card</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="ref">Receipt ref</label>
              <input id="ref" type="text" value={draft.ref} onChange={(e) => updateDraft({ ref: e.target.value })} />
            </div>
          </div>
          {costInCashbook && cur ? <CashAccountField id="costAccount" direction="out" currency={cur} choice={costAccount} /> : null}
          <label style={{ display: "block", fontFamily: "var(--mono)", fontSize: 10.5, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--ink-soft)", marginBottom: 5 }}>
            Receipt photo
          </label>
          <CaptureField
            file={costFile}
            onChange={setCostFile}
            idleText="Optional — but a float can't be reconciled without one."
          />
          <button className="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save cost"}</button>
        </form>
        )}
      </div>
      </div>
      {canWrite ? (
        <BulkImportForm
          onImported={async () => {
            await loadBootstrap();
            if (tripId) await loadDetail(tripId);
          }}
        />
      ) : null}
      {printJob ? <LedgerPrintSheet trip={printJob.trip} costs={printJob.costs} allocations={printJob.allocations} lang={printJob.lang} group={printJob.group} events={printJob.events} onDone={() => setPrintJob(null)} /> : null}
    </>
  );
}

function LedgerPrintSheet({
  trip,
  costs,
  allocations,
  lang,
  group,
  events,
  onDone,
}: {
  trip: BoardTrip;
  costs: TripCost[];
  allocations: TripAllocation[];
  lang: PrintLang;
  group?: "day" | "route" | "category";
  events?: TripEvent[];
  onDone: () => void;
}) {
  useEffect(() => {
    const handler = () => onDone();
    window.addEventListener("afterprint", handler);
    return () => window.removeEventListener("afterprint", handler);
  }, [onDone]);

  return createPortal(
    <div id="sheet"><TripLedgerBody trip={trip} costs={costs} allocations={allocations} lang={lang} group={group} events={events} /></div>,
    document.body,
  );
}

function BulkImportForm({ onImported }: { onImported: () => Promise<void> }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<{ inserted: number; errors: { row: number; message: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    const file = inputRef.current?.files?.[0];
    if (!file) return setError("Choose a file to upload.");
    setUploading(true);
    setError(null);
    setResult(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/trip-costs/bulk", { method: "POST", body: form });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || res.statusText);
      setResult(body);
      if (body.inserted) {
        toast.success(`${body.inserted} cost${body.inserted === 1 ? "" : "s"} imported`);
        await onImported();
      }
      if (inputRef.current) inputRef.current.value = "";
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  }

  return (
    // Folded away: most costs are logged one at a time above, so the
    // spreadsheet import opens only when it's wanted.
    <details className="panel bulk-import" style={{ marginTop: 16 }} open={!!result || !!error}>
      <summary className="panel-head">
        <h2>Import costs from a spreadsheet</h2>
        <span className="r-min">CSV or Excel, many trips at once</span>
      </summary>
      <form className="panel-body" onSubmit={handleUpload}>
        <div style={{ marginBottom: 12 }}>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- downloads a file from an API route, not a page transition; next/link doesn't apply */}
          <a className="act" href="/api/trip-costs/bulk-template">Download template</a>
        </div>
        {error ? <div className="note bad">{error}</div> : null}
        <div className="field">
          <label htmlFor="bulkFile">CSV or Excel file</label>
          <input ref={inputRef} id="bulkFile" type="file" accept=".csv,.xlsx" />
        </div>
        <button className="primary" type="submit" disabled={uploading}>{uploading ? "Uploading…" : "Upload"}</button>
        {result ? (
          <div style={{ marginTop: 13 }}>
            {result.inserted ? (
              <div className="note good">{result.inserted} cost{result.inserted === 1 ? "" : "s"} imported.</div>
            ) : null}
            {result.errors.length ? (
              <div className="note bad">
                {result.errors.length} row{result.errors.length === 1 ? "" : "s"} skipped:
                <ul style={{ marginTop: 6, paddingLeft: 18 }}>
                  {result.errors.map((e, i) => <li key={i}>Row {e.row}: {e.message}</li>)}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </form>
    </details>
  );
}

function EditCostForm({
  cost,
  curOpts,
  fx,
  onSaved,
  onCancel,
}: {
  cost: TripCost;
  curOpts: string[];
  fx: BootstrapPayload["fx"];
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const [category, setCategory] = useState(cost.category);
  const [amount, setAmount] = useState(String(cost.amount));
  const [currency, setCurrency] = useState(cost.currency);
  const [incurredOn, setIncurredOn] = useState(cost.incurred_on);
  const [description, setDescription] = useState(cost.description ?? "");
  const [location, setLocation] = useState(cost.location ?? "");
  const [receiptRef, setReceiptRef] = useState(cost.receipt_ref ?? "");
  const [liters, setLiters] = useState(cost.liters != null ? String(cost.liters) : "");
  const [pricePerLiter, setPricePerLiter] = useState(cost.price_per_liter != null ? String(cost.price_per_liter) : "");
  const [emptyReturn, setEmptyReturn] = useState(cost.is_empty_return);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<AuditLogEntry[] | null>(null);

  useEffect(() => {
    fetch(`/api/trip-costs/${cost.id}`)
      .then((res) => (res.ok ? res.json() : { entries: [] }))
      .then((body) => setHistory(body.entries ?? []));
  }, [cost.id]);

  const amtNum = parseFloat(amount);
  const fxRate = fx.find((r) => r.currency === currency);
  const rateToUsd = currency === "USD" ? 1 : fxRate?.rate_to_usd;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!Number.isFinite(amtNum) || amtNum <= 0) return setError("Enter an amount greater than zero.");
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/trip-costs/${cost.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        category,
        amount: amtNum,
        currency,
        incurred_on: incurredOn,
        description: description.trim() || null,
        location: location.trim() || null,
        receipt_ref: receiptRef.trim() || null,
        liters: liters || null,
        price_per_liter: pricePerLiter || null,
        is_empty_return: emptyReturn,
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setError(body.error || res.statusText);
    }
    toast.success("Cost entry updated");
    await onSaved();
  }

  return (
    <div className="panel-body">
      <form onSubmit={handleSubmit}>
        {error ? <div className="note bad">{error}</div> : null}
        <div className="field">
          <label htmlFor="ecCat">Category</label>
          <select id="ecCat" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATS.map((c) => <option key={c} value={c}>{lab(c).replace(/^./, (x) => x.toUpperCase())}</option>)}
          </select>
        </div>
        {category === "fuel" ? (
          <div className="row">
            <div className="field">
              <label htmlFor="ecLiters">Liters</label>
              <input id="ecLiters" type="number" step="0.01" min="0" value={liters} onChange={(e) => setLiters(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="ecPpl">Price per liter</label>
              <input id="ecPpl" type="number" step="0.0001" min="0" value={pricePerLiter} onChange={(e) => setPricePerLiter(e.target.value)} />
            </div>
          </div>
        ) : null}
        <div className="row3">
          <div className="field">
            <label htmlFor="ecAmt">Amount</label>
            <input id="ecAmt" type="number" step="0.01" min="0" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="ecCur">Currency</label>
            <select id="ecCur" value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {curOpts.map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ecWhen">Date</label>
            <input id="ecWhen" type="date" value={incurredOn} onChange={(e) => setIncurredOn(e.target.value)} />
          </div>
        </div>
        <div className={"stamp" + (Number.isFinite(amtNum) && amtNum > 0 ? " live" : "")}>
          <span className="native">{Number.isFinite(amtNum) && amtNum > 0 ? m2(amtNum, currency) : "—"}</span>
          <span className="arrow">→</span>
          <span className={"usd" + (Number.isFinite(amtNum) && amtNum > 0 ? "" : " idle")}>
            {Number.isFinite(amtNum) && amtNum > 0 && rateToUsd !== undefined ? m2(amtNum * rateToUsd) : "USD 0.00"}
          </span>
          <span className="rate">
            {currency === "USD"
              ? "Recorded directly in USD — no conversion needed."
              : fxRate
                ? <>Rate on file <b>1 {currency} = {Number(fxRate.rate_to_usd).toFixed(8)} USD</b> · dated {fxRate.effective_on}</>
                : `No rate on file for ${currency}.`}
          </span>
        </div>
        <div className="field">
          <label htmlFor="ecDesc">Description</label>
          <input id="ecDesc" type="text" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="ecLoc">Location</label>
            <input id="ecLoc" type="text" value={location} onChange={(e) => setLocation(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="ecRef">Receipt ref</label>
            <input id="ecRef" type="text" value={receiptRef} onChange={(e) => setReceiptRef(e.target.value)} />
          </div>
        </div>
        <div className="check" style={{ marginBottom: 13 }}>
          <input type="checkbox" id="ecEmptyReturn" checked={emptyReturn} onChange={(e) => setEmptyReturn(e.target.checked)} />
          <label htmlFor="ecEmptyReturn">Empty return leg</label>
        </div>
        <button className="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save changes"}</button>
        <button className="ghost" type="button" onClick={onCancel}>Cancel</button>
      </form>
      <div className="d-sec" style={{ marginTop: 16, paddingLeft: 0, paddingRight: 0, borderBottom: "none" }}>
        <h3>Edit history</h3>
        {history === null ? (
          <div className="d-hint">Loading…</div>
        ) : history.length ? (
          <ul className="list" style={{ maxHeight: 220 }}>
            {history.map((h, i) => (
              <li key={i}>
                <div>
                  <div className="r-no">{lab(h.field)}</div>
                  <div style={{ fontSize: 13 }}>{h.old_value ?? "—"} → {h.new_value ?? "—"}</div>
                  <div className="r-mono">{h.edited_by_email} · {new Date(h.edited_at).toLocaleString()}</div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="d-hint">No edits yet.</div>
        )}
      </div>
    </div>
  );
}

function CaptureField({
  file,
  onChange,
  idleText,
}: {
  file: File | null;
  onChange: (f: File | null) => void;
  idleText: string;
}) {
  const [preparing, setPreparing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const raw = e.target.files?.[0];
    if (!raw) return;
    setPreparing(true);
    const ready = await prepareFile(raw);
    setPreparing(false);
    onChange(ready);
  }

  return (
    <div className={"capture" + (file ? " has" : "")}>
      <input ref={inputRef} type="file" accept="image/*,application/pdf" capture="environment" onChange={handleFile} style={{ display: "none" }} />
      <button className="btn" type="button" onClick={() => inputRef.current?.click()}>Attach</button>
      {file && file.type.startsWith("image/") ? (
        // eslint-disable-next-line @next/next/no-img-element -- ephemeral local object URL preview, not worth next/image's remote-optimization machinery
        <img className="thumb" src={URL.createObjectURL(file)} alt="" />
      ) : null}
      <span className="state">
        {preparing ? "Preparing…" : file ? <><b>{file.name}</b> · {(file.size / 1024).toFixed(0)} KB</> : idleText}
      </span>
      {file ? <button className="clear" type="button" onClick={() => onChange(null)}>✕</button> : null}
    </div>
  );
}

// Money allocated to the trip set against everything it has spent, whoever
// paid -- the on-screen twin of the printed ledger's balance statement.
// The money allocated to the trip against everything the trip has cost so
// far, whoever paid it (see lib/tripStatement): what's left, or how far the
// trip has gone beyond its funds.
function FundsSummary({ allocations, costs }: { allocations: TripAllocation[]; costs: TripCost[] }) {
  const s = buildTripStatement(allocations, costs);
  const over = s.balance < 0;
  return (
    <div className="d-sec">
      <div className="d-figs" style={{ marginTop: 0 }}>
        <div><div className="k">Funds allocated</div><div className="v">{m2(s.allocated)}</div></div>
        <div><div className="k">Trip costs</div><div className="v">{m2(s.spent)}</div></div>
        <div>
          <div className="k">{over ? "Over the funds by" : "Left from the funds"}</div>
          <div className={"v" + (over ? " neg" : "")}>{m2(Math.abs(s.balance))}</div>
        </div>
      </div>
      {s.allocated > 0 ? (
        <div className="budget" aria-hidden="true">
          <span className="budget-track">
            <span
              className={"budget-bar" + (s.spent > s.allocated ? " over" : s.spent / s.allocated >= 0.9 ? " near" : "")}
              style={{ width: `${Math.min(100, (s.spent / s.allocated) * 100)}%` }}
            />
          </span>
          <div className="budget-foot">
            <span>{Math.round((s.spent / s.allocated) * 100)}% of the funds used</span>
            <span>{m2(s.spent)} of {m2(s.allocated)}</span>
          </div>
        </div>
      ) : null}
      <div className="d-hint" style={{ marginTop: 8 }}>
        Every cost on the trip counts against its funds, whoever paid it.
      </div>
    </div>
  );
}

// Money made available for the trip: an advance to the driver, an agent or
// staff. It leaves the chosen cashbook account, and the trip's costs are
// counted against it.
function AllocateFundsForm({
  tripId,
  curOpts,
  fx,
  onChanged,
}: {
  tripId: string | null;
  curOpts: string[];
  fx: FxRate[];
  onChanged: () => Promise<void>;
}) {
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [allocatedOn, setAllocatedOn] = useState(today(useCompanyTimeZone()));
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amtNum = parseFloat(amount);
  const rateToUsd = currency === "USD" ? 1 : fx.find((r) => r.currency === currency)?.rate_to_usd;
  const cashAccount = useCashAccountChoice("out", currency);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!tripId) return;
    setSaving(true);
    setError(null);
    const res = await fetch("/api/trip-allocations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tripId, amount: amtNum, currency, allocatedOn, description, reference, cashAccountId: cashAccount.submitted }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setError(body.error || res.statusText);
    }
    toast.success(`Allocated ${m2(amtNum, currency)}`);
    setAmount("");
    setDescription("");
    setReference("");
    await onChanged();
  }

  return (
    <form className="panel-body" onSubmit={handleSubmit}>
      {error ? <div className="note bad">{error}</div> : null}
      <div className="d-hint" style={{ marginBottom: 12 }}>
        Money made available for this trip, such as an advance to the driver, an agent or staff. Every cost on the trip counts against it.
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="alAmt">Amount</label>
          <input id="alAmt" type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="alCur">Currency</label>
          <select id="alCur" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {curOpts.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="alDate">Date</label>
        <input id="alDate" type="date" value={allocatedOn} onChange={(e) => setAllocatedOn(e.target.value)} />
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="alDesc">Description</label>
          <input id="alDesc" type="text" placeholder="e.g. Trip advance, collected by the agent" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="alRef">Reference</label>
          <input id="alRef" type="text" placeholder="e.g. M-Pesa code" value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
      </div>
      <CashAccountField id="alAccount" direction="out" currency={currency} choice={cashAccount} />
      {currency !== "USD" && Number.isFinite(amtNum) && amtNum > 0 ? (
        <div className="d-hint" style={{ marginBottom: 10 }}>
          {rateToUsd !== undefined ? `≈ ${m2(amtNum * rateToUsd)} at the rate on file` : `No exchange rate on file for ${currency}.`}
        </div>
      ) : null}
      <button className="primary" type="submit" disabled={saving || !(amtNum > 0) || !allocatedOn}>
        {saving ? "Saving…" : "Allocate funds"}
      </button>
    </form>
  );
}

function DocsTab({
  trip,
  documents,
  tripId,
  onOpen,
  onChanged,
  canWrite,
}: {
  trip: BoardTrip | null;
  documents: TripDocument[];
  tripId: string | null;
  onOpen: (docId: string) => void;
  onChanged: () => Promise<void>;
  canWrite: boolean;
}) {
  const [docType, setDocType] = useState(DOCTYPES[0]);
  const [docNumber, setDocNumber] = useState("");
  const [docFile, setDocFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const pod = documents.find((d) => d.doc_type === "pod");
  const podDone = pod?.status === "received";
  const showPodCall = !podDone && trip && ["delivered", "in_transit", "at_border"].includes(trip.status);

  async function markPod() {
    if (!pod || !tripId) return;
    const res = await fetch(`/api/trip-documents/${pod.id}/mark-pod`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tripId }),
    });
    if (res.ok) {
      toast.success("POD received — delivery invoice unlocked");
      await onChanged();
    }
  }

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (!docFile || !tripId) return setNote("Choose a file to upload.");
    setSaving(true);
    setNote(null);
    try {
      const ready = await prepareFile(docFile);
      const form = new FormData();
      form.append("file", ready);
      form.append("tripId", tripId);
      const uploadRes = await fetch("/api/storage/upload", { method: "POST", body: form });
      if (!uploadRes.ok) throw new Error((await uploadRes.json().catch(() => ({}))).error || "upload failed");
      const { path } = await uploadRes.json();

      const res = await fetch("/api/trip-documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tripId, docType, storagePath: path, docNumber: docNumber.trim() || null }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);

      toast.success("Document uploaded");
      setDocNumber("");
      setDocFile(null);
      await onChanged();
    } catch (err) {
      setNote("Upload failed: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {showPodCall && canWrite ? (
        <div className="pod-call">
          <p>The delivery half can&apos;t be invoiced until the POD is in hand. Upload it below, then <b>mark it received</b>.</p>
          <button className="primary settle" disabled={!pod?.storage_path} onClick={markPod}>Mark POD received</button>
        </div>
      ) : null}
      <ul className="list">
        {documents.length ? documents.map((d) => (
          <li key={d.id}>
            <div>
              <div style={{ fontFamily: "var(--cond)", fontWeight: 600, fontSize: 14, letterSpacing: ".04em", textTransform: "uppercase" }}>{lab(d.doc_type)}</div>
              <div className="r-mono">{d.doc_number || "no number"}{d.issued_on ? " · issued " + d.issued_on : ""}{d.received_on ? " · received " + d.received_on : ""}</div>
              <div className="r-mono">
                {d.storage_path ? <a href="#" onClick={(e) => { e.preventDefault(); onOpen(d.id); }}>view file</a> : "no file attached"}
              </div>
            </div>
            <span className={"pill " + ({ pending: "warn", issued: "violet", lodged: "violet", cleared: "good", received: "good", rejected: "bad" }[d.status] || "grey")}>
              {d.status}
            </span>
          </li>
        )) : <li className="empty">No documents on this trip yet.</li>}
      </ul>
      {canWrite ? (
        <form className="panel-body" style={{ background: "var(--ground)", borderTop: "1px solid var(--rule)" }} onSubmit={handleUpload}>
          {note ? <div className="note bad">{note}</div> : null}
          <div className="field">
            <label htmlFor="dType">Add or replace a document</label>
            <select id="dType" value={docType} onChange={(e) => setDocType(e.target.value)}>
              {DOCTYPES.map((d) => <option key={d} value={d}>{lab(d).replace(/^./, (x) => x.toUpperCase())}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="dNum">Document number</label>
            <input id="dNum" type="text" value={docNumber} onChange={(e) => setDocNumber(e.target.value)} />
          </div>
          <CaptureField file={docFile} onChange={setDocFile} idleText="Photo or PDF." />
          <button className="primary" type="submit" disabled={saving}>{saving ? "Uploading…" : "Upload document"}</button>
        </form>
      ) : null}
    </div>
  );
}
