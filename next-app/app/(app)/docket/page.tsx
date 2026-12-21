"use client";

import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { m2, lab, today } from "@/lib/format";
import { prepareFile } from "@/lib/imagePrep";
import { PageLoading } from "@/lib/components/Loading";
import { TripLedgerBody } from "@/lib/components/TripLedgerBody";
import type { PrintLang } from "@/lib/print/translations";
import type { AuditLogEntry, BootstrapPayload, BoardTrip, FxRate, TripAllocation, TripCharge, TripCost, TripDocument, TripEvent } from "@/lib/types";
import { ChargesTab } from "./charges";
import { buildTripStatement } from "@/lib/tripStatement";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { CashAccountField, useCashAccountChoice } from "@/lib/components/CashAccountField";
import { RouteTrack } from "@/lib/components/RouteTrack";
import { MoneyStrip } from "@/lib/components/MoneyStrip";
import { AppDialog } from "@/lib/components/Dialog";
import { STATUS_PILL } from "@/lib/trips/status";
import { AddCostsDialog } from "./add-costs";
import { CaptureField } from "./capture";
import { CATS } from "./cats";
import { COST_VIEWS, CostsSection, dayMonth, type CostView } from "./costs-list";
import { TripSwitcher } from "./switcher";

// The Cost docket: one trip at a time -- what it cost, the money given to
// it, the extra charges passed back to the customer, and its documents.
// The band names the trip (with a search to switch), its route and its
// money; under it, each section has its own list and its own way to add.
// Nothing to fill in is on screen until it's asked for: costs are added
// in a pop-up (several at once from the driver's sheet, one with its
// receipt, or copied from a past trip), as are funds.

const DOCTYPES = [
  "pod", "consignment_note", "cmr", "packing_list", "t1_transit", "customs_entry",
  "delivery_note", "weighbridge_ticket", "insurance", "permit", "other",
];

// Mirrors lib/auth/permissions.ts's CAN_MANAGE_TRIPS/CAN_OVERRIDE_RECORDS --
// UI convenience only (hides actions a role can't use), the route handlers
// are the real check.
const CAN_MANAGE_TRIPS = ["owner", "admin", "ops"];
// lib/auth/permissions.ts's CAN_RECORD_CHARGES: extra charges, and the customer's OK.
const CAN_RECORD_CHARGES = ["owner", "admin", "ops", "finance"];
const CAN_OVERRIDE_RECORDS = ["owner", "admin"];

type Section = "costs" | "funds" | "charges" | "docs";
const COST_VIEW_KEY = "safi:docket-costs";

// A small menu opened from a button: the band's print and ⋯ menus.
function Menu({ label, buttonClass, children }: { label: ReactNode; buttonClass: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="dk-menu" ref={ref}>
      <button type="button" className={buttonClass} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{label}</button>
      {open ? <div className="dk-menu-pop right" role="menu">{children(() => setOpen(false))}</div> : null}
    </div>
  );
}

export default function DocketPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The company's data, shared with every page (lib/components/Bootstrap.tsx).
  const boot = useBootstrap();
  const { data } = boot;
  const loadBootstrap = async () => { await boot.refresh(); };
  const timeZone = useCompanyTimeZone();
  // This trip's costs and documents couldn't be read.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tripId, setTripId] = useState<string | null>(null);
  const [costs, setCosts] = useState<TripCost[]>([]);
  const [allocations, setAllocations] = useState<TripAllocation[]>([]);
  const [documents, setDocuments] = useState<TripDocument[]>([]);
  const [charges, setCharges] = useState<TripCharge[]>([]);
  // A link can open a trip's documents (?tab=docs: Billing's "Add POD"),
  // its extra charges (?tab=charges) or its funds (?tab=funds).
  const [section, setSection] = useState<Section>(() => {
    const t = searchParams.get("tab");
    return t === "docs" || t === "charges" || t === "funds" ? t : "costs";
  });
  // How the costs are grouped: by route, day, category, or newest first.
  // Remembered in this browser.
  const [costView, setCostView] = useState<CostView>(() => {
    try {
      const saved = localStorage.getItem(COST_VIEW_KEY);
      return COST_VIEWS.some((v) => v.key === saved) ? (saved as CostView) : "route";
    } catch {
      return "route";
    }
  });
  // The open trip's history (its border times), for the route grouping.
  const [history, setHistory] = useState<{ tripId: string; events: TripEvent[] | null } | null>(null);
  // The pop-ups: adding costs, changing one, giving the trip funds, importing.
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TripCost | null>(null);
  const [allocating, setAllocating] = useState(false);
  const [importing, setImporting] = useState(false);
  // The ledger to print, laid out as the costs are grouped.
  const [printJob, setPrintJob] = useState<{ trip: BoardTrip; costs: TripCost[]; allocations: TripAllocation[]; lang: PrintLang; group?: "day" | "route" | "category"; events?: TripEvent[] } | null>(null);
  const [preparingPrint, setPreparingPrint] = useState(false);

  useEffect(() => {
    if (printJob) window.print();
  }, [printJob]);

  function pickCostView(v: CostView) {
    setCostView(v);
    try {
      localStorage.setItem(COST_VIEW_KEY, v);
    } catch {
      // not remembered; the choice still applies
    }
  }

  // The border times behind the route grouping, read once per trip when
  // it's shown. An answer for a trip no longer open is dropped.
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
      setLoadError("Couldn't load this trip's costs and documents. Try refreshing.");
      return;
    }
    setLoadError(null);
    const body = await res.json();
    setCosts(body.costs ?? []);
    setAllocations(body.allocations ?? []);
    setDocuments(body.documents ?? []);
    setCharges(body.charges ?? []);
  }

  useEffect(() => {
    if (!tripId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetching this trip's costs/documents when the selected trip changes
    loadDetail(tripId);
  }, [tripId]);

  if (!data) return <PageLoading kicker="Cost docket" figs={0} body="split" />;

  const open = data.board.filter((t) => !["closed", "cancelled"].includes(t.status));
  const trip = data.board.find((t) => t.trip_id === tripId) || null;
  // French by default for a DRC customer; either can be picked to print.
  const tripCountry = data.customers.find((c) => c.id === trip?.customer_id)?.country;
  const defaultLang: PrintLang = tripCountry === "CD" ? "fr" : "en";

  // USD is always a valid entry currency (no conversion needed), whether
  // or not the org has ever bothered to add a redundant "1 USD = 1 USD"
  // row to fx_rates.
  const curOpts = Array.from(new Set([...data.fx.map((r) => r.currency), "USD"])).sort((a, b) => {
    const order = ["USD", "TZS", "ZMW", "CDF"];
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const canWrite = CAN_MANAGE_TRIPS.includes(data.role);
  const canOverride = CAN_OVERRIDE_RECORDS.includes(data.role);
  const funds = buildTripStatement(allocations, costs);
  const pendingDocs = documents.filter((d) => d.status === "pending").length;
  const waitingCharges = charges.filter((c) => !c.agreed_at && !c.invoice_id).length;
  const reload = async () => { if (tripId) { await loadDetail(tripId); await loadBootstrap(); } };

  function pickTrip(id: string) {
    setTripId(id);
    router.replace(`/docket?trip=${id}`, { scroll: false });
  }

  // Print the ledger the way the costs are grouped. By route needs the
  // trip's border times: the ones on screen, else read now.
  async function printLedger(lang: PrintLang) {
    if (!trip || preparingPrint) return;
    const base = { trip, costs, allocations, lang };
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
        toast.error("Couldn't read the trip's border times to print it by route. Try again, or group it another way.");
        return;
      }
      events = body.events ?? [];
    }
    setPrintJob({ ...base, group: "route", events: events ?? [] });
  }

  async function removeCost(c: TripCost) {
    if (!confirm(`Remove ${lab(c.category)} of ${m2(c.amount, c.currency)} on ${dayMonth(c.incurred_on)}?`)) return false;
    const res = await fetch(`/api/trip-costs/${c.id}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error("Couldn't remove it: " + ((await res.json().catch(() => null))?.error ?? "try again"));
      return false;
    }
    toast.success("Cost removed");
    await reload();
    return true;
  }

  async function removeCosts(ids: string[]) {
    if (!ids.length || !confirm(`Remove ${ids.length} cost${ids.length === 1 ? "" : "s"}?`)) return false;
    const res = await fetch("/api/trip-costs/bulk", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) {
      toast.error("Couldn't remove them: " + ((await res.json().catch(() => null))?.error ?? "try again"));
      return false;
    }
    toast.success(`${ids.length} cost${ids.length === 1 ? "" : "s"} removed`);
    await reload();
    return true;
  }

  async function removeAllocation(id: string) {
    if (!confirm("Remove this allocation?")) return;
    const res = await fetch(`/api/trip-allocations/${id}`, { method: "DELETE" });
    if (res.ok && tripId) {
      toast.success("Allocation removed");
      await loadDetail(tripId);
    }
  }

  async function openFile(costId?: string, docId?: string) {
    const qs = costId ? `costId=${costId}` : `docId=${docId}`;
    const res = await fetch(`/api/storage/signed-url?${qs}`);
    if (!res.ok) return;
    const { url } = await res.json();
    window.open(url, "_blank", "noopener");
  }

  const sections: { key: Section; label: string; badge?: string; warn?: boolean }[] = [
    { key: "costs", label: "Costs", badge: costs.length ? String(costs.length) : undefined },
    { key: "funds", label: "Funds", badge: allocations.length ? String(allocations.length) : undefined },
    { key: "charges", label: "Extra charges", badge: waitingCharges ? String(waitingCharges) : charges.length ? String(charges.length) : undefined, warn: waitingCharges > 0 },
    { key: "docs", label: "Documents", badge: pendingDocs ? String(pendingDocs) : undefined, warn: pendingDocs > 0 },
  ];

  return (
    <>
      {bootstrapProblem(boot) || loadError ? <div className="note bad">{bootstrapProblem(boot) || loadError}</div> : null}
      <section className="ops-band dk-band" aria-label="Cost docket">
        <div className="ops-band-top dk-band-top">
          <TripSwitcher trips={open} current={trip} onPick={pickTrip} />
          {trip ? (
            <div className="ops-actions">
              <Menu label={preparingPrint ? "Preparing…" : "Print ledger ▾"} buttonClass="act">
                {(close) => (
                  <>
                    <button type="button" role="menuitem" onClick={() => { close(); void printLedger(defaultLang); }}>{defaultLang === "fr" ? "In French" : "In English"}</button>
                    <button type="button" role="menuitem" onClick={() => { close(); void printLedger(defaultLang === "fr" ? "en" : "fr"); }}>{defaultLang === "fr" ? "In English" : "In French"}</button>
                    <div className="dk-menu-note">Grouped as the costs are shown</div>
                  </>
                )}
              </Menu>
              {canWrite ? (
                <Menu label={<span aria-label="More">⋯</span>} buttonClass="act dk-more-btn">
                  {(close) => <button type="button" role="menuitem" onClick={() => { close(); setImporting(true); }}>Import costs from a spreadsheet</button>}
                </Menu>
              ) : null}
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
            <MoneyStrip trip={trip} funds={{ allocated: funds.allocated, balance: funds.balance }} />
          </div>
        ) : null}
      </section>

      {trip ? (
        <>
          <div className="dk-sections">
            <div className="dk-tabs" role="tablist" aria-label="Sections">
              {sections.map((s) => (
                <button key={s.key} type="button" role="tab" aria-selected={section === s.key} className={section === s.key ? "on" : ""} onClick={() => setSection(s.key)}>
                  {s.label}{s.badge ? <span className={"dk-badge" + (s.warn ? " warn" : "")}>{s.badge}</span> : null}
                </button>
              ))}
            </div>
            {section === "costs" && canWrite ? (
              <button type="button" className="primary dk-add" onClick={() => setAdding(true)}>+ Add costs</button>
            ) : section === "funds" && canWrite ? (
              <button type="button" className="primary dk-add" onClick={() => setAllocating(true)}>+ Allocate funds</button>
            ) : null}
          </div>

          {section === "costs" ? (
            <CostsSection
              trip={trip}
              costs={costs}
              events={history?.tripId === trip.trip_id ? history.events : null}
              timeZone={timeZone}
              view={costView}
              onView={pickCostView}
              canWrite={canWrite}
              canOverride={canOverride}
              onEdit={setEditing}
              onRemove={removeCost}
              onRemoveMany={removeCosts}
              onReceipt={(c) => openFile(c.id)}
            />
          ) : section === "funds" ? (
            <div className="dk-card dk-funds">
              <FundsSummary allocations={allocations} costs={costs} />
              {allocations.length ? (
                <ul className="dk-rows">
                  {[...allocations].sort((a, b) => b.allocated_on.localeCompare(a.allocated_on)).map((a) => (
                    <li key={a.id} className="dk-row">
                      <span className="dk-date">{dayMonth(a.allocated_on)}</span>
                      <span className="dk-what"><b>{a.description || "Funds allocated"}</b>{a.reference ? <span className="dk-sub">ref {a.reference}</span> : null}</span>
                      <span className="dk-paid" />
                      <span className="dk-native">{a.currency !== "USD" ? m2(a.amount, a.currency) : ""}</span>
                      <span className="dk-usd">{m2(a.amount_usd)}</span>
                      {canWrite ? <button type="button" className="dk-menu-btn" aria-label="Remove this allocation" onClick={() => removeAllocation(a.id)}>×</button> : <span />}
                    </li>
                  ))}
                </ul>
              ) : <div className="dk-empty">No funds given to this trip yet.{canWrite ? " Allocate funds when an advance goes to the driver, an agent or staff." : ""}</div>}
            </div>
          ) : section === "charges" ? (
            <div className="dk-card dk-pad">
              <ChargesTab
                trip={trip}
                charges={charges}
                costs={costs}
                currencies={curOpts}
                canWrite={CAN_RECORD_CHARGES.includes(data.role)}
                onChanged={reload}
              />
            </div>
          ) : (
            <div className="dk-card">
              <DocsTab
                trip={trip}
                documents={documents}
                tripId={tripId}
                onOpen={(docId) => openFile(undefined, docId)}
                onChanged={reload}
                canWrite={canWrite}
              />
            </div>
          )}

          {/* On a phone the way to add stays at hand under the list. */}
          {section === "costs" && canWrite ? (
            <div className="dk-dock">
              <div><span>{costs.length} cost{costs.length === 1 ? "" : "s"}</span><b>{m2(costs.reduce((s, c) => s + Number(c.amount_usd), 0))}</b></div>
              <button type="button" className="primary" onClick={() => setAdding(true)}>+ Add costs</button>
            </div>
          ) : null}
        </>
      ) : (
        <div className="dk-empty">No open trips. A trip shows here from when it&apos;s created until it&apos;s closed.</div>
      )}

      {adding && trip ? (
        <AddCostsDialog trip={trip} costs={costs} fx={data.fx} curOpts={curOpts} timeZone={timeZone} onClose={() => setAdding(false)} onSaved={reload} />
      ) : null}
      {editing ? (
        <AppDialog className="dk-dialog narrow" kicker={`${trip?.trip_no ?? ""} · change a cost`} title={`${lab(editing.category).replace(/^./, (x) => x.toUpperCase())} · ${m2(editing.amount, editing.currency)}`} onClose={() => setEditing(null)}>
          <EditCostForm cost={editing} curOpts={curOpts} fx={data.fx} onSaved={async () => { setEditing(null); await reload(); }} onCancel={() => setEditing(null)} />
        </AppDialog>
      ) : null}
      {allocating && trip ? (
        <AppDialog className="dk-dialog narrow" kicker={`${trip.trip_no} · ${trip.customer}`} title="Allocate funds" onClose={() => setAllocating(false)}>
          <AllocateFundsForm tripId={trip.trip_id} curOpts={curOpts} fx={data.fx} onChanged={async () => { setAllocating(false); if (tripId) await loadDetail(tripId); }} />
        </AppDialog>
      ) : null}
      {importing ? (
        <AppDialog className="dk-dialog narrow" kicker="Cost docket" title="Import costs from a spreadsheet" sub="CSV or Excel, for many trips at once" onClose={() => setImporting(false)}>
          <BulkImportForm onImported={reload} />
        </AppDialog>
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
    <form className="dk-pad" onSubmit={handleUpload}>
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
