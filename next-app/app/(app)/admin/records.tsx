"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { lab, num, today } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { BILLING_CYCLES, BILLING_LABEL, cycleOf, withAdvance } from "@/lib/billing/periodic";
import type { BootstrapPayload, RouteCostTemplateLine, ScheduleRow } from "@/lib/types";

// Admin's five record lists -- Customers, Trucks, Drivers, Routes, Rate
// cards -- each a full-width table you can read without opening anything,
// and one pop-up to add or edit a record. Everything in the pop-up saves
// together: a customer's details and payment schedule, a route's details,
// other border crossings and cost template.
//
// Client-side UI config only -- labels, hints, field types, select options.
// Deliberately NOT the security boundary (that's lib/admin/entities.ts,
// server-only, which filters what a save may write).

export type RecordKind = "customers" | "trucks" | "drivers" | "routes" | "rate_cards";
export const RECORD_KINDS: RecordKind[] = ["customers", "trucks", "drivers", "routes", "rate_cards"];
export const isRecordKind = (v: string): v is RecordKind => (RECORD_KINDS as string[]).includes(v);

// Mirrors lib/estimates/validateCostTemplate.ts's ESTIMATE_CATEGORIES.
const ESTIMATE_CATS = [
  "fuel", "border_fees", "customs_duty", "clearing_agent", "tolls",
  "weighbridge", "permits", "escort", "demurrage", "detention",
  "repairs", "tyres", "police", "parking", "offloading", "tracking",
  "transfer_fees", "other",
];
const BASIS_LABEL: Record<RouteCostTemplateLine["basis"], string> = { per_trip: "trip", per_tonne: "tonne", per_cbm: "m³", per_km: "km" };
const COUNTRY_LABEL: Record<string, string> = { ZM: "Zambia", TZ: "Tanzania", CD: "DR Congo", RW: "Rwanda", Other: "Other" };
const RATE_BASIS_LABEL: Record<string, string> = { per_trip: "Per trip", per_tonne: "Per tonne", per_cbm: "Per m³" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Row = Record<string, unknown> & { id: string };
type Ctx = { data: BootstrapPayload; todayIso: string };

type FieldType = "text" | "number" | "date" | "select" | "fk" | "tags" | "email" | "tel";
type FieldConfig = {
  k: string;
  label: string;
  type: FieldType;
  section: string;
  span?: 1 | 2 | 3 | 4;
  req?: boolean;
  def?: string | number | ((todayIso: string) => string);
  hint?: string;
  placeholder?: string;
  opts?: string[];
  optLabels?: Record<string, string>;
  from?: "customers" | "routes";
};

type Column = { label: string; width: string; align?: "right"; cell: (r: Row, ctx: Ctx) => ReactNode };
type Filter = { key: string; label: string; test: (r: Row, ctx: Ctx) => boolean };

type KindConfig = {
  one: string;
  permission: "fleet" | "commercial";
  // Has is_active: deactivate / reactivate, and Active / Inactive filters.
  toggle: boolean;
  sections: string[];
  fields: FieldConfig[];
  title: (r: Row, ctx: Ctx) => string;
  columns: Column[];
  search: (r: Row, ctx: Ctx) => string;
  filters: Filter[];
};

const two = (a: ReactNode, b?: ReactNode) => (
  <>
    <div className="rec-a">{a}</div>
    {b ? <div className="rec-b">{b}</div> : null}
  </>
);
const pill = (text: string, tone: "violet" | "grey" | "good" = "grey") => <span className={"pill " + tone}>{text}</span>;
const ACTIVE_FILTERS: Filter[] = [
  { key: "active", label: "Active", test: (r) => r.is_active !== false },
  { key: "inactive", label: "Inactive", test: (r) => r.is_active === false },
  { key: "all", label: "All", test: () => true },
];

// A customer's payment schedule in a few words: "70% on loading · 30% on
// delivery" when the shares are whole, else the amounts typed.
function scheduleSummary(rows: ScheduleRow[]) {
  const sorted = rows.slice().sort((a, b) => a.seq - b.seq);
  const whole = sorted.every((r) => Number.isInteger(Number(r.pct)));
  if (whole || sorted.some((r) => r.amount == null)) {
    return sorted.map((r) => `${Math.round(Number(r.pct) * 100) / 100}% ${r.label.charAt(0).toLowerCase() + r.label.slice(1)}`).join(" · ");
  }
  const total = sorted.reduce((s, r) => s + Number(r.amount), 0);
  return `${sorted.map((r) => num(Number(r.amount))).join(" · ")} of ${num(total)}`;
}

export const RECORDS: Record<RecordKind, KindConfig> = {
  customers: {
    one: "customer",
    permission: "commercial",
    toggle: true,
    sections: ["Details", "Contact", "Billing"],
    fields: [
      { k: "name", label: "Name", type: "text", section: "Details", span: 2, req: true },
      { k: "country", label: "Country", type: "select", section: "Details", opts: ["ZM", "TZ", "CD", "RW", "Other"], optLabels: COUNTRY_LABEL },
      { k: "tpin", label: "Tax ID / TPIN", type: "text", section: "Details" },
      { k: "contact_name", label: "Contact person", type: "text", section: "Contact" },
      { k: "contact_phone", label: "Phone", type: "tel", section: "Contact" },
      { k: "contact_email", label: "Email", type: "email", section: "Contact", span: 2 },
      {
        k: "billing", label: "How they're billed", type: "select", section: "Billing", span: 3, opts: BILLING_CYCLES, optLabels: BILLING_LABEL, def: "per_trip",
        hint: "Monthly or bi-weekly: one invoice a period, raised from Billing → To invoice once the period has ended. With an advance, each trip's advance is still invoiced on its own.",
      },
      { k: "payment_days", label: "Days to pay", type: "number", section: "Billing", def: 0, hint: "0 = on presentation." },
      { k: "payment_terms", label: "Payment terms", type: "text", section: "Billing", span: 4, def: "50% on loading, 50% on delivery. USD only.", hint: "Printed on their invoices." },
    ],
    title: (r) => String(r.name || ""),
    columns: [
      { label: "Customer", width: "24%", cell: (r) => two(String(r.name), [COUNTRY_LABEL[String(r.country)] ?? r.country, r.tpin ? `TPIN ${r.tpin}` : null].filter(Boolean).join(" · ")) },
      { label: "Contact", width: "22%", cell: (r) => two(String(r.contact_name || r.contact_email || r.contact_phone || "—"), r.contact_name ? String(r.contact_phone || r.contact_email || "") : r.contact_email ? String(r.contact_phone || "") : "") },
      {
        label: "Billing", width: "15%",
        cell: (r) => {
          const cycle = cycleOf(r.billing as string);
          if (!cycle) return pill("Per trip");
          const name = cycle === "monthly" ? "Monthly" : "Bi-weekly";
          return pill(withAdvance(r.billing as string) ? `${name} · advance` : name, "violet");
        },
      },
      {
        label: "Payment schedule", width: "23%",
        cell: (r, { data }) => {
          const own = data.paymentMilestones.filter((m) => m.customer_id === r.id);
          if (own.length) return two(scheduleSummary(own), `Own schedule · ${own.length} step${own.length === 1 ? "" : "s"}`);
          return two(scheduleSummary(data.paymentMilestones.filter((m) => m.customer_id === null)), "Company default");
        },
      },
      { label: "To pay", width: "8%", align: "right", cell: (r) => <span className="rec-num">{Number(r.payment_days) ? `${r.payment_days} days` : "on receipt"}</span> },
    ],
    search: (r) => [r.name, r.tpin, r.contact_name, r.contact_email, r.contact_phone].join(" "),
    filters: ACTIVE_FILTERS,
  },
  trucks: {
    one: "truck",
    permission: "fleet",
    toggle: true,
    sections: ["Truck", "Registration", "Running"],
    fields: [
      { k: "fleet_no", label: "Fleet number", type: "text", section: "Truck", req: true },
      { k: "truck_type", label: "Type", type: "select", section: "Truck", opts: ["flatbed", "tanker", "tipper", "other"], optLabels: { flatbed: "Flatbed", tanker: "Tanker", tipper: "Tipper", other: "Other" }, def: "flatbed" },
      { k: "make_model", label: "Make / model", type: "text", section: "Truck", span: 2, def: "SHACMAN X3000" },
      { k: "horse_reg", label: "Horse registration", type: "text", section: "Registration", span: 2, req: true },
      { k: "trailer_reg", label: "Current trailer", type: "text", section: "Registration", span: 2, hint: "Each trip records the trailer it loads with; a different one updates this." },
      { k: "tank_capacity_l", label: "Tank (litres)", type: "number", section: "Running" },
      { k: "purchase_date", label: "Purchase date", type: "date", section: "Running", hint: "Anchors the payback on Reports." },
    ],
    title: (r) => String(r.fleet_no || ""),
    columns: [
      { label: "Truck", width: "24%", cell: (r) => two(String(r.fleet_no), [r.truck_type && r.truck_type !== "flatbed" ? cap(String(r.truck_type)) : null, r.make_model].filter(Boolean).join(" · ")) },
      { label: "Registration", width: "26%", cell: (r) => two(String(r.horse_reg || "—"), r.trailer_reg ? `Trailer ${r.trailer_reg}` : "No trailer recorded") },
      { label: "Tank", width: "14%", align: "right", cell: (r) => <span className="rec-num">{r.tank_capacity_l ? `${num(Number(r.tank_capacity_l))} L` : "—"}</span> },
      { label: "Bought", width: "20%", cell: (r) => (r.purchase_date ? dayLabel(String(r.purchase_date)) : <span className="rec-b">—</span>) },
    ],
    search: (r) => [r.fleet_no, r.horse_reg, r.trailer_reg, r.make_model].join(" "),
    filters: ACTIVE_FILTERS,
  },
  drivers: {
    one: "driver",
    permission: "fleet",
    toggle: true,
    sections: ["Driver", "Documents"],
    fields: [
      { k: "full_name", label: "Full name", type: "text", section: "Driver", span: 2, req: true },
      { k: "phone", label: "Phone", type: "tel", section: "Driver" },
      { k: "nationality", label: "Nationality", type: "select", section: "Driver", opts: ["TZ", "ZM", "CD", "RW", "Other"], optLabels: COUNTRY_LABEL },
      { k: "licence_no", label: "Licence number", type: "text", section: "Documents", span: 2 },
      { k: "passport_no", label: "Passport number", type: "text", section: "Documents", span: 2 },
    ],
    title: (r) => String(r.full_name || ""),
    columns: [
      { label: "Driver", width: "30%", cell: (r) => two(String(r.full_name), String(r.phone || "")) },
      { label: "Nationality", width: "16%", cell: (r) => (r.nationality ? COUNTRY_LABEL[String(r.nationality)] ?? String(r.nationality) : "—") },
      { label: "Licence", width: "19%", cell: (r) => <span className="rec-num">{String(r.licence_no || "—")}</span> },
      { label: "Passport", width: "19%", cell: (r) => <span className="rec-num">{String(r.passport_no || "—")}</span> },
    ],
    search: (r) => [r.full_name, r.phone, r.licence_no, r.passport_no].join(" "),
    filters: ACTIVE_FILTERS,
  },
  routes: {
    one: "route",
    permission: "fleet",
    toggle: false,
    sections: ["Route", "Border crossings"],
    fields: [
      { k: "name", label: "Route name", type: "text", section: "Route", span: 2, req: true },
      { k: "distance_km", label: "Km, one way", type: "number", section: "Route" },
      { k: "target_days", label: "Target days", type: "number", section: "Route", hint: "Later shows as late." },
      { k: "origin", label: "From", type: "text", section: "Route", span: 2, req: true },
      { k: "destination", label: "To", type: "text", section: "Route", span: 2, req: true },
      { k: "borders", label: "Usual crossings, in order", type: "tags", section: "Border crossings", span: 4, placeholder: "Tunduma/Nakonde, Kasumbalesa", hint: "Comma separated." },
    ],
    title: (r) => String(r.name || ""),
    columns: [
      { label: "Route", width: "27%", cell: (r) => two(String(r.name), `${r.origin ?? "—"} → ${r.destination ?? "—"}`) },
      {
        label: "Border crossings", width: "27%",
        cell: (r, { data }) => {
          const others = data.routeBorderPaths.filter((p) => p.route_id === r.id).length;
          return two(((r.borders as string[]) || []).join(" → ") || "None listed", others ? `+ ${others} other way${others === 1 ? "" : "s"}` : "");
        },
      },
      { label: "Distance", width: "11%", align: "right", cell: (r) => <span className="rec-num">{r.distance_km ? `${num(Number(r.distance_km))} km` : "—"}</span> },
      { label: "Target", width: "9%", align: "right", cell: (r) => <span className="rec-num">{r.target_days ? `${r.target_days} days` : "—"}</span> },
      {
        label: "Cost template", width: "12%",
        cell: (r, { data }) => {
          const n = data.routeCostTemplates.filter((c) => c.route_id === r.id).length;
          return n ? `${n} line${n === 1 ? "" : "s"}` : <span className="rec-b">None</span>;
        },
      },
    ],
    search: (r) => [r.name, r.origin, r.destination, ...(((r.borders as string[]) || []))].join(" "),
    filters: [],
  },
  rate_cards: {
    one: "rate card",
    permission: "commercial",
    toggle: false,
    sections: ["Rate"],
    fields: [
      { k: "customer_id", label: "Customer", type: "fk", section: "Rate", span: 2, from: "customers", req: true },
      { k: "route_id", label: "Route", type: "fk", section: "Rate", span: 2, from: "routes", req: true },
      { k: "commodity", label: "Commodity", type: "text", section: "Rate", span: 2 },
      { k: "rate_amount", label: "Rate", type: "number", section: "Rate", req: true },
      { k: "rate_currency", label: "Currency", type: "select", section: "Rate", opts: ["USD"], def: "USD" },
      { k: "rate_basis", label: "Per", type: "select", section: "Rate", span: 2, opts: ["per_trip", "per_tonne", "per_cbm"], optLabels: RATE_BASIS_LABEL, def: "per_trip" },
      { k: "valid_from", label: "Valid from", type: "date", section: "Rate", def: (t) => t },
      { k: "valid_to", label: "Valid to", type: "date", section: "Rate", hint: "Blank while it's current." },
    ],
    title: (r, { data }) => [data.customers.find((c) => c.id === r.customer_id)?.name, data.routes.find((x) => x.id === r.route_id)?.name].filter(Boolean).join(" · "),
    columns: [
      { label: "Customer", width: "25%", cell: (r, { data }) => two(data.customers.find((c) => c.id === r.customer_id)?.name || "—", String(r.commodity || "")) },
      { label: "Route", width: "25%", cell: (r, { data }) => data.routes.find((x) => x.id === r.route_id)?.name || "—" },
      { label: "Rate", width: "17%", align: "right", cell: (r) => two(<span className="rec-num">{`${r.rate_currency} ${num(Number(r.rate_amount))}`}</span>, (RATE_BASIS_LABEL[String(r.rate_basis)] ?? lab(String(r.rate_basis))).toLowerCase()) },
      {
        label: "Valid", width: "17%",
        cell: (r, { todayIso }) => {
          const expired = !!r.valid_to && String(r.valid_to) < todayIso;
          return two(expired ? pill("expired") : pill("current", "good"), `${dayLabel(String(r.valid_from))}${r.valid_to ? ` – ${dayLabel(String(r.valid_to))}` : " on"}`);
        },
      },
    ],
    search: (r, { data }) => [data.customers.find((c) => c.id === r.customer_id)?.name, data.routes.find((x) => x.id === r.route_id)?.name, r.commodity].join(" "),
    filters: [
      { key: "current", label: "Current", test: (r, { todayIso }) => !r.valid_to || String(r.valid_to) >= todayIso },
      { key: "expired", label: "Expired", test: (r, { todayIso }) => !!r.valid_to && String(r.valid_to) < todayIso },
      { key: "all", label: "All", test: () => true },
    ],
  },
};

export function recordsOf(kind: RecordKind, data: BootstrapPayload): Row[] {
  const lists: Record<RecordKind, unknown[]> = { customers: data.customers, trucks: data.trucks, drivers: data.drivers, routes: data.routes, rate_cards: data.rateCards };
  return lists[kind] as Row[];
}

// The list: a search box, filters, and a table with an Edit button per row.
export function RecordsList({ kind, data, canEdit, onOpen }: { kind: RecordKind; data: BootstrapPayload; canEdit: boolean; onOpen: (id: string) => void }) {
  const cfg = RECORDS[kind];
  const timeZone = useCompanyTimeZone();
  const ctx: Ctx = { data, todayIso: today(timeZone) };
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState(cfg.filters[0]?.key ?? "all");
  const all = recordsOf(kind, data);
  const test = cfg.filters.find((f) => f.key === filter)?.test ?? (() => true);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter((r) => test(r, ctx) && (!words.length || words.every((w) => cfg.search(r, ctx).toLowerCase().includes(w))));

  return (
    <section className="panel rec-panel">
      <div className="rec-tools">
        <label className="rec-sr" htmlFor="recSearch">Search {kind.replace("_", " ")}</label>
        <input id="recSearch" type="search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        {cfg.filters.length ? (
          <div className="rec-filters" role="group" aria-label="Show">
            {cfg.filters.map((f) => (
              <button key={f.key} type="button" className={"chip" + (filter === f.key ? " on" : "")} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {f.label}<span className="c">{all.filter((r) => f.test(r, ctx)).length}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {rows.length ? (
        <div className="rec-scroll">
          <table className="rec-table">
            <thead>
              <tr>
                {cfg.columns.map((c) => <th key={c.label} scope="col" style={{ width: c.width, textAlign: c.align }}>{c.label}</th>)}
                <th scope="col" style={{ width: "8%" }}><span className="rec-sr">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.is_active === false ? "off" : undefined} onClick={() => onOpen(r.id)}>
                  {cfg.columns.map((c) => <td key={c.label} data-label={c.label} style={{ textAlign: c.align }}>{c.cell(r, ctx)}</td>)}
                  <td className="rec-act">
                    <button type="button" className="rec-edit" aria-label={`${canEdit ? "Edit" : "View"} ${cfg.title(r, ctx)}`} onClick={(e) => { e.stopPropagation(); onOpen(r.id); }}>
                      {canEdit ? "Edit" : "View"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">{all.length ? "Nothing matches." : `No ${cfg.one}s yet.`}</div>
      )}
    </section>
  );
}

// A payment-schedule step as edited: an amount typed, its share worked out.
export type ScheduleDraft = { label: string; amount: number | null; requires_pod: boolean };

const draftsOf = (rows: ScheduleRow[]): ScheduleDraft[] =>
  rows.slice().sort((a, b) => a.seq - b.seq).map((r) => ({ label: r.label, amount: r.amount ?? Number(r.pct), requires_pod: r.requires_pod }));

export const scheduleProblem = (rows: ScheduleDraft[]) =>
  !rows.length ? "Add at least one step." : rows.some((r) => !r.label.trim() || !(Number(r.amount) > 0)) ? "Each step needs a name and an amount." : null;

// An amount box that shows "6,000.00" and takes plain digits while typed in.
function AmountInput({ value, onChange, disabled, label }: { value: number | null; onChange: (v: number | null) => void; disabled: boolean; label: string }) {
  // What's typed, shown only while the box has focus; otherwise the amount
  // itself, so a change from outside (Undo) always shows.
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState("");
  return (
    <input
      type="text"
      inputMode="decimal"
      className="rec-amt"
      aria-label={label}
      disabled={disabled}
      value={focused ? draft : value == null ? "" : money(Number(value))}
      onFocus={() => { setDraft(value == null ? "" : String(value)); setFocused(true); }}
      onBlur={() => setFocused(false)}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value.replace(/,/g, ""));
        onChange(e.target.value.trim() === "" || !Number.isFinite(n) ? null : n);
      }}
    />
  );
}

// Steps, amounts, shares and "needs POD", for the company default and a
// customer's own schedule alike.
export function ScheduleTable({ rows, onChange, canEdit }: { rows: ScheduleDraft[]; onChange: (rows: ScheduleDraft[]) => void; canEdit: boolean }) {
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const set = (i: number, patch: Partial<ScheduleDraft>) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <>
      <table className="rec-mini">
        <thead>
          <tr>
            <th scope="col" style={{ width: "44%" }}>Step</th>
            <th scope="col" style={{ width: "20%", textAlign: "right" }}>Amount (USD)</th>
            <th scope="col" style={{ width: "11%", textAlign: "right" }}>Share</th>
            <th scope="col" style={{ width: "15%" }}>Needs POD</th>
            <th scope="col" style={{ width: "10%" }}><span className="rec-sr">Remove</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td className="rec-wide"><input type="text" aria-label={`Step ${i + 1} name`} placeholder="e.g. On loading" value={r.label} disabled={!canEdit} onChange={(e) => set(i, { label: e.target.value })} /></td>
              <td><AmountInput label={`Step ${i + 1} amount in USD`} value={r.amount} disabled={!canEdit} onChange={(amount) => set(i, { amount })} /></td>
              <td className="rec-share">{total > 0 && r.amount ? `${((Number(r.amount) / total) * 100).toFixed(2)}%` : "—"}</td>
              <td>
                <label className="rec-check"><input type="checkbox" checked={r.requires_pod} disabled={!canEdit} onChange={(e) => set(i, { requires_pod: e.target.checked })} />{r.requires_pod ? "Yes" : "No"}</label>
              </td>
              <td className="rec-x">{canEdit ? <button type="button" className="rec-remove" aria-label={`Remove step ${i + 1}`} onClick={() => onChange(rows.filter((_, idx) => idx !== i))}>×</button> : null}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td className="rec-wide">{canEdit ? <button type="button" className="rec-add" onClick={() => onChange([...rows, { label: "", amount: null, requires_pod: false }])}>+ Add step</button> : <span className="rec-b">Total</span>}</td>
            <td className="rec-share rec-total">{money(total)}</td>
            <td className="rec-share">{total > 0 ? "100%" : ""}</td>
            <td></td>
            <td></td>
          </tr>
        </tfoot>
      </table>
      {total > 0 ? (
        <p className="rec-note">Each trip is invoiced these shares of its freight: a trip of USD {money(total)} gets exactly the amounts above.</p>
      ) : null}
    </>
  );
}

type CostDraft = { category: string; amount: number | null; currency: string; basis: RouteCostTemplateLine["basis"] };
type CrossingDraft = { id?: string; label: string; borders: string[] };

function CostTable({ rows, onChange, canEdit }: { rows: CostDraft[]; onChange: (rows: CostDraft[]) => void; canEdit: boolean }) {
  const set = (i: number, patch: Partial<CostDraft>) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <>
      {rows.length ? (
        <table className="rec-mini">
          <thead>
            <tr>
              <th scope="col" style={{ width: "40%" }}>Cost type</th>
              <th scope="col" style={{ width: "24%", textAlign: "right" }}>Amount (USD)</th>
              <th scope="col" style={{ width: "26%" }}>Per</th>
              <th scope="col" style={{ width: "10%" }}><span className="rec-sr">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="rec-wide">
                  <select aria-label={`Line ${i + 1} cost type`} value={r.category} disabled={!canEdit} onChange={(e) => set(i, { category: e.target.value })}>
                    {!ESTIMATE_CATS.includes(r.category) ? <option value={r.category}>{cap(lab(r.category))} (not allowed)</option> : null}
                    {ESTIMATE_CATS.map((c) => <option key={c} value={c}>{cap(lab(c))}</option>)}
                  </select>
                </td>
                <td><AmountInput label={`Line ${i + 1} amount in USD`} value={r.amount} disabled={!canEdit} onChange={(amount) => set(i, { amount })} /></td>
                <td>
                  <select aria-label={`Line ${i + 1} per`} value={r.basis} disabled={!canEdit} onChange={(e) => set(i, { basis: e.target.value as CostDraft["basis"] })}>
                    {(Object.keys(BASIS_LABEL) as CostDraft["basis"][]).map((b) => <option key={b} value={b}>{cap(BASIS_LABEL[b])}</option>)}
                  </select>
                </td>
                <td className="rec-x">{canEdit ? <button type="button" className="rec-remove" aria-label={`Remove line ${i + 1}`} onClick={() => onChange(rows.filter((_, idx) => idx !== i))}>×</button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="rec-note">No lines yet: the Estimator won&apos;t show an estimate for this route.</p>
      )}
      {canEdit ? (
        <div><button type="button" className="rec-add" onClick={() => onChange([...rows, { category: ESTIMATE_CATS[0], amount: null, currency: "USD", basis: "per_trip" }])}>+ Add a cost line</button></div>
      ) : null}
    </>
  );
}

function Crossings({ rows, onChange, canEdit }: { rows: CrossingDraft[]; onChange: (rows: CrossingDraft[]) => void; canEdit: boolean }) {
  const [label, setLabel] = useState("");
  const [borders, setBorders] = useState("");
  const list = borders.split(",").map((s) => s.trim()).filter(Boolean);
  function add(e?: FormEvent) {
    e?.preventDefault();
    if (!label.trim() || !list.length) return;
    onChange([...rows, { label: label.trim(), borders: list }]);
    setLabel("");
    setBorders("");
  }
  return (
    <div className="rec-ways">
      <div className="rec-sub">Other ways, for trips that cross elsewhere</div>
      {rows.map((p, i) => (
        <div key={p.id ?? `new-${i}`} className="rec-way">
          <div><div className="rec-a">{p.label}</div><div className="rec-b">{p.borders.join(" → ")}</div></div>
          {canEdit ? <button type="button" className="rec-remove" aria-label={`Remove ${p.label}`} onClick={() => onChange(rows.filter((_, idx) => idx !== i))}>×</button> : null}
        </div>
      ))}
      {!rows.length && !canEdit ? <p className="rec-note">None.</p> : null}
      {canEdit ? (
        <div className="rec-way-add">
          <input type="text" aria-label="Name of the other way" placeholder="e.g. Via Mokambo" value={label} onChange={(e) => setLabel(e.target.value)} />
          <input type="text" aria-label="Its crossings, in order, comma separated" placeholder="Tunduma/Nakonde, Mokambo" value={borders} onChange={(e) => setBorders(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(e); }} />
          <button type="button" className="rec-add" disabled={!label.trim() || !list.length} onClick={() => add()}>+ Add</button>
        </div>
      ) : null}
    </div>
  );
}

function FieldInput({ field, value, onChange, data, disabled }: { field: FieldConfig; value: unknown; onChange: (v: unknown) => void; data: BootstrapPayload; disabled: boolean }) {
  const id = "rf_" + field.k;
  let control: ReactNode;
  if (field.type === "select") {
    control = (
      <select id={id} value={String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {value != null && value !== "" && !field.opts!.includes(String(value)) ? <option value={String(value)}>{String(value)}</option> : null}
        {value == null || value === "" ? <option value="">—</option> : null}
        {field.opts!.map((o) => <option key={o} value={o}>{field.optLabels?.[o] ?? o}</option>)}
      </select>
    );
  } else if (field.type === "fk") {
    const src = (field.from === "customers" ? data.customers : data.routes).filter((r) => r.is_active !== false || r.id === value);
    control = (
      <select id={id} value={String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {src.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    );
  } else {
    control = (
      <input
        id={id}
        type={field.type === "number" ? "number" : field.type === "date" ? "date" : field.type === "email" ? "email" : field.type === "tel" ? "tel" : "text"}
        step={field.type === "number" ? "any" : undefined}
        placeholder={field.placeholder}
        value={String(value ?? "")}
        disabled={disabled}
        onChange={(e) => onChange(field.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value)}
      />
    );
  }
  return (
    <div className={"field" + (field.span && field.span > 1 ? ` span${field.span}` : "")}>
      <label htmlFor={id}>{field.label}{field.req ? " *" : ""}</label>
      {control}
      {field.hint ? <div className="hint">{field.hint}</div> : null}
    </div>
  );
}

// The pop-up: add or edit one record. A native <dialog>, so it traps focus
// and Esc closes it; closing with unsaved changes asks first.
export function RecordDialog({
  kind,
  id,
  data,
  canEdit,
  onClose,
  onSaved,
}: {
  kind: RecordKind;
  id: string | null;
  data: BootstrapPayload;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const cfg = RECORDS[kind];
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const ctx: Ctx = { data, todayIso };
  const ref = useRef<HTMLDialogElement>(null);
  const existing = id ? recordsOf(kind, data).find((r) => r.id === id) ?? null : null;

  // Everything the pop-up edits, as it opened: what "unsaved changes" is
  // measured against.
  const [start] = useState(() => {
    const values: Record<string, unknown> = {};
    for (const f of cfg.fields) {
      const v = existing?.[f.k];
      values[f.k] = existing
        ? f.type === "tags" ? ((v as string[] | null) ?? []).join(", ") : v ?? (f.type === "number" ? null : "")
        : typeof f.def === "function" ? f.def(todayIso) : f.def ?? (f.type === "number" ? null : "");
    }
    const own = id ? data.paymentMilestones.filter((m) => m.customer_id === id) : [];
    return {
      values,
      ownSchedule: own.length > 0,
      schedule: draftsOf(own.length ? own : data.paymentMilestones.filter((m) => m.customer_id === null)),
      costs: (id ? data.routeCostTemplates.filter((c) => c.route_id === id) : []).map((c) => ({ category: c.category, amount: Number(c.amount), currency: c.currency, basis: c.basis })) as CostDraft[],
      crossings: (id ? data.routeBorderPaths.filter((p) => p.route_id === id) : []).map((p) => ({ id: p.id, label: p.label, borders: p.borders })) as CrossingDraft[],
    };
  });
  const [values, setValues] = useState(start.values);
  const [ownSchedule, setOwnSchedule] = useState(start.ownSchedule);
  const [schedule, setSchedule] = useState(start.schedule);
  const [costs, setCosts] = useState(start.costs);
  const [crossings, setCrossings] = useState(start.crossings);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  const scheduleChanged = ownSchedule !== start.ownSchedule || (ownSchedule && JSON.stringify(schedule) !== JSON.stringify(start.schedule));
  const costsChanged = JSON.stringify(costs) !== JSON.stringify(start.costs);
  const crossingsChanged = JSON.stringify(crossings) !== JSON.stringify(start.crossings);
  const dirty = canEdit && (JSON.stringify(values) !== JSON.stringify(start.values) || (kind === "customers" && scheduleChanged) || (kind === "routes" && (costsChanged || crossingsChanged)));

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    const first = d.querySelector<HTMLElement>(".rec-body input:not([type=checkbox]):not(:disabled), .rec-body select:not(:disabled)");
    first?.focus();
    return () => { if (d.open) d.close(); };
  }, []);

  function requestClose() {
    if (saving) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }

  async function send(url: string, method: string, body?: unknown) {
    const res = await fetch(url, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || res.statusText);
    return json as { id?: string };
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    for (const f of cfg.fields) {
      const v = values[f.k];
      if (f.req && (v === null || v === undefined || String(v).trim() === "")) return setError(`${f.label} is required.`);
    }
    if (kind === "customers" && ownSchedule) {
      const p = scheduleProblem(schedule);
      if (p) return setError(`Payment schedule: ${p}`);
    }
    if (kind === "routes" && costsChanged) {
      const odd = costs.find((c) => !ESTIMATE_CATS.includes(c.category));
      if (odd) return setError(`Cost template: "${cap(lab(odd.category))}" can't be in a route's template; change that line's type or remove it.`);
      if (costs.some((c) => !(Number(c.amount) > 0))) return setError("Cost template: each line needs an amount.");
    }

    setSaving(true);
    setError(null);
    const payload: Record<string, unknown> = {};
    for (const f of cfg.fields) {
      payload[f.k] = f.type === "tags"
        ? String(values[f.k] || "").split(",").map((s) => s.trim()).filter(Boolean)
        : f.type === "fk" && values[f.k] === "" ? null : values[f.k];
    }
    if (!id && cfg.toggle) payload.is_active = true;

    let recordId = id;
    try {
      if (id) await send(`/api/admin/${kind}/${id}`, "PATCH", payload);
      else recordId = (await send(`/api/admin/${kind}`, "POST", payload)).id ?? null;
    } catch (err) {
      setSaving(false);
      return setError(err instanceof Error ? err.message : "Couldn't save.");
    }

    // The rest saves after the record itself (a new one needs its id first).
    const problems: string[] = [];
    if (recordId && kind === "customers" && scheduleChanged) {
      await send(`/api/admin/customers/${recordId}/payment-schedule`, "PUT", { milestones: ownSchedule ? schedule : [] })
        .catch((err: Error) => problems.push(`the payment schedule (${err.message})`));
    }
    if (recordId && kind === "routes") {
      if (costsChanged) {
        await send(`/api/admin/routes/${recordId}/cost-template`, "PUT", { lines: costs })
          .catch((err: Error) => problems.push(`the cost template (${err.message})`));
      }
      if (crossingsChanged) {
        const kept = new Set(crossings.map((c) => c.id).filter(Boolean));
        for (const old of start.crossings) {
          if (old.id && !kept.has(old.id)) {
            await send(`/api/admin/routes/${recordId}/paths/${old.id}`, "DELETE").catch((err: Error) => problems.push(`removing "${old.label}" (${err.message})`));
          }
        }
        for (const c of crossings.filter((x) => !x.id)) {
          await send(`/api/admin/routes/${recordId}/paths`, "POST", { label: c.label, borders: c.borders }).catch((err: Error) => problems.push(`adding "${c.label}" (${err.message})`));
        }
      }
    }
    await onSaved();
    setSaving(false);
    if (problems.length) {
      toast.error(`Saved the ${cfg.one}, but not ${problems.join(", ")}. Open it again to retry.`);
    } else {
      toast.success(id ? "Saved" : `${cap(cfg.one)} added`);
    }
    onClose();
  }

  async function toggleActive() {
    if (!id || !existing) return;
    setSaving(true);
    try {
      const nowActive = existing.is_active === false;
      await send(`/api/admin/${kind}/${id}`, "PATCH", { is_active: nowActive });
      toast.success(nowActive ? "Reactivated" : "Deactivated");
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change it.");
      setSaving(false);
    }
  }

  const title = existing ? cfg.title(existing, ctx) || cap(cfg.one) : `New ${cfg.one}`;
  const kicker = existing ? `${canEdit ? "Edit" : "View"} ${cfg.one}` : `Add a ${cfg.one}`;
  const defaultSummary = scheduleSummary(data.paymentMilestones.filter((m) => m.customer_id === null));

  return (
    <dialog
      ref={ref}
      className="rec-dialog"
      aria-labelledby="recTitle"
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); requestClose(); } }}
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      // The browser closed it some other way: tell the page. (Not when it's
      // open again by now -- closing it on unmount queues this event, and
      // in development React mounts it twice.)
      onClose={() => { if (!ref.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
    >
      <form className="rec-form" onSubmit={save} noValidate>
        <div className="rec-head">
          <div>
            <div className="rec-kicker">{kicker}</div>
            <h2 id="recTitle" className="rec-title">{title}</h2>
          </div>
          <button type="button" className="rec-close" aria-label="Close" onClick={requestClose}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        <div className="rec-body">
          {error ? <div className="note bad" role="alert">{error}</div> : null}
          {existing?.is_active === false ? <div className="note">This {cfg.one} is inactive: it isn&apos;t offered for new trips.</div> : null}
          {cfg.sections.map((section) => (
            <section key={section} className="rec-sec">
              <h3>{section}</h3>
              <div className="rec-grid">
                {cfg.fields.filter((f) => f.section === section).map((f) => (
                  <FieldInput key={f.k} field={f} value={values[f.k]} data={data} disabled={!canEdit} onChange={(v) => setValues((cur) => ({ ...cur, [f.k]: v }))} />
                ))}
              </div>
              {kind === "routes" && section === "Border crossings" ? <Crossings rows={crossings} onChange={setCrossings} canEdit={canEdit} /> : null}
            </section>
          ))}

          {kind === "customers" ? (
            <section className="rec-sec">
              <div className="rec-sec-head">
                <h3>Payment schedule</h3>
                <div className="rec-choice" role="radiogroup" aria-label="Which payment schedule">
                  <label className={ownSchedule ? "on" : undefined}>
                    <input type="radio" name="recSched" checked={ownSchedule} disabled={!canEdit} onChange={() => setOwnSchedule(true)} />Own schedule
                  </label>
                  <label className={!ownSchedule ? "on" : undefined}>
                    <input type="radio" name="recSched" checked={!ownSchedule} disabled={!canEdit} onChange={() => setOwnSchedule(false)} />Company default
                  </label>
                </div>
              </div>
              {ownSchedule ? (
                <ScheduleTable rows={schedule} onChange={setSchedule} canEdit={canEdit} />
              ) : (
                <p className="rec-note">Invoiced on the company default{defaultSummary ? `: ${defaultSummary}` : ""}. It&apos;s set under Admin → Payment schedule.</p>
              )}
            </section>
          ) : null}

          {kind === "routes" ? (
            <section className="rec-sec">
              <div className="rec-sec-head">
                <h3>Cost template</h3>
                <span className="rec-b">What the Estimator starts from for this route</span>
              </div>
              <CostTable rows={costs} onChange={setCosts} canEdit={canEdit} />
            </section>
          ) : null}
        </div>

        <div className="rec-foot">
          {confirmClose ? (
            <>
              <span className="rec-warn" role="alert">Close without saving your changes?</span>
              <div className="rec-btns">
                <button type="button" className="rec-btn" onClick={() => setConfirmClose(false)}>Keep editing</button>
                <button type="button" className="rec-btn bad" onClick={onClose}>Discard changes</button>
              </div>
            </>
          ) : (
            <>
              {canEdit && existing && cfg.toggle ? (
                <button type="button" className="rec-btn link-bad" disabled={saving} onClick={toggleActive}>
                  {existing.is_active === false ? `Reactivate ${cfg.one}` : `Deactivate ${cfg.one}`}
                </button>
              ) : <span />}
              <div className="rec-btns">
                {dirty ? <span className="rec-dirty">Unsaved changes</span> : null}
                <button type="button" className="rec-btn" onClick={requestClose}>{canEdit ? "Cancel" : "Close"}</button>
                {canEdit ? <button type="submit" className="rec-btn main" disabled={saving}>{saving ? "Saving…" : existing ? `Save ${cfg.one}` : `Add ${cfg.one}`}</button> : null}
              </div>
            </>
          )}
        </div>
      </form>
    </dialog>
  );
}

// Admin -> Payment schedule: the company default, in the same table.
export function DefaultSchedulePanel({ data, canEdit, onSaved }: { data: BootstrapPayload; canEdit: boolean; onSaved: () => Promise<void> }) {
  const saved = useMemo(() => draftsOf(data.paymentMilestones.filter((m) => m.customer_id === null)), [data.paymentMilestones]);
  const savedKey = JSON.stringify(saved);
  const [rows, setRows] = useState(saved);
  const [base, setBase] = useState(savedKey);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // When the saved schedule itself changes (a save here or elsewhere),
  // start again from it; a background refresh that changes nothing keeps
  // what's being typed.
  if (base !== savedKey) {
    setBase(savedKey);
    setRows(saved);
  }
  const dirty = JSON.stringify(rows) !== savedKey;

  async function save() {
    const p = scheduleProblem(rows);
    if (p) return setError(p);
    setSaving(true);
    setError(null);
    const res = await fetch("/api/admin/payment-schedule", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ milestones: rows }) });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setSaving(false);
      return setError(body.error || res.statusText);
    }
    await onSaved();
    setSaving(false);
    toast.success("Payment schedule saved");
  }

  return (
    <section className="panel rec-panel">
      <div className="panel-body rec-default">
        <p className="rec-note" style={{ marginTop: 0 }}>
          How customers without a schedule of their own are invoiced: any number of steps, each with its amount on a typical trip. A customer can have their own instead, in their pop-up under Customers.
        </p>
        {error ? <div className="note bad" role="alert">{error}</div> : null}
        <ScheduleTable rows={rows} onChange={setRows} canEdit={canEdit} />
        {canEdit ? (
          <div className="rec-btns" style={{ justifyContent: "flex-end", marginTop: 14 }}>
            {dirty ? <span className="rec-dirty">Unsaved changes</span> : null}
            {dirty ? <button type="button" className="rec-btn" onClick={() => { setRows(saved); setError(null); }}>Undo changes</button> : null}
            <button type="button" className="rec-btn main" disabled={saving || !dirty} onClick={save}>{saving ? "Saving…" : "Save schedule"}</button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
