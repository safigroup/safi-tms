"use client";

import { useEffect, useRef, useState } from "react";
import { dayIn, durationLabel, lab, m2 } from "@/lib/format";
import { LoadingRows } from "@/lib/components/Loading";
import { costsByCategory, costsByDay, costsByLeg, type LegGroup } from "@/lib/trips/legs";
import type { BoardTrip, TripCost, TripEvent } from "@/lib/types";

// The Cost docket's Costs section: the trip's costs grouped by where on the
// route they were paid (or by day, by type, or newest first), each group
// with its total and share and foldable; a bar of where the money went
// above; one ⋯ menu per cost, and a Select mode for removing several.

export type CostView = "route" | "day" | "category" | "latest";
export const COST_VIEWS: { key: CostView; label: string; title: string }[] = [
  { key: "route", label: "Route", title: "Under each stretch of road and each border, in route order." },
  { key: "day", label: "Day", title: "Under the day each was paid, oldest first." },
  { key: "category", label: "Category", title: "Under each type (fuel, border fees…), the biggest first." },
  { key: "latest", label: "Latest first", title: "Every cost as logged, newest first." },
];

const PAID_BY: Record<string, string> = { driver_float: "Driver float", office: "Office", agent: "Agent", card: "Card" };
// The bar's colours, biggest type first; the rest share the last.
const BAR = ["#1E3A5F", "#5B8DBE", "#C17F0A", "#12875A", "#9A6FB0", "#B9B2A4"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const dayMonth = (iso: string) => {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
};
const weekday = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};
export const catName = (c: string) => lab(c).replace(/^./, (x) => x.toUpperCase());
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "");
const count = (n: number) => `${n} cost${n === 1 ? "" : "s"}`;

type Group = { key: string; title: string; sub: string; kind?: string; totalUsd: number; costs: TripCost[] };

// When the truck was on a stretch of road or at a border, from its history.
function legWhen(g: LegGroup, timeZone: string) {
  const day = dayIn(timeZone);
  const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  const l = g.leg;
  if (l.kind === "border") {
    if (!l.arrivedAt) return "no border times logged";
    const a = day(l.arrivedAt);
    const c = l.clearedAt ? day(l.clearedAt) : null;
    const waited = l.clearedAt && l.clearedAt !== l.arrivedAt ? `${durationLabel(new Date(l.clearedAt).getTime() - new Date(l.arrivedAt).getTime())} at the border, ` : "";
    return `${waited}${dayMonth(a)} ${clock(l.arrivedAt)}${c ? ` → ${c !== a ? dayMonth(c) + " " : ""}${clock(l.clearedAt!)}` : ""}`;
  }
  if (l.kind === "road") {
    if (l.fromDay && l.toDay) return l.fromDay === l.toDay ? `on the road, ${dayMonth(l.fromDay)}` : `on the road, ${dayMonth(l.fromDay)} → ${dayMonth(l.toDay)}`;
    return l.fromDay ? `on the road from ${dayMonth(l.fromDay)}` : "on the road";
  }
  if (l.kind === "unplaced") return "no place on the route named, and no border times to go by";
  return "";
}

function groupsFor(view: CostView, trip: BoardTrip, costs: TripCost[], events: TripEvent[] | null, timeZone: string): Group[] | null {
  if (view === "latest") {
    // newest first; on the same day, the order they came in (newest first)
    const sorted = [...costs].sort((a, b) => b.incurred_on.localeCompare(a.incurred_on));
    return [{ key: "all", title: "", sub: "", totalUsd: sorted.reduce((s, c) => s + Number(c.amount_usd), 0), costs: sorted }];
  }
  if (view === "day") {
    return costsByDay(costs).map((g) => ({ key: g.day, title: `${weekday(g.day)} ${dayMonth(g.day)} ${g.day.slice(0, 4)}`, sub: count(g.costs.length), totalUsd: g.totalUsd, costs: g.costs }));
  }
  if (view === "category") {
    return costsByCategory(costs).map((g) => ({
      key: g.category,
      title: catName(g.category),
      sub: [count(g.costs.length), g.liters > 0 ? `${Math.round(g.liters).toLocaleString("en-US")} L at ${m2(g.litersUsd / g.liters)} a litre` : ""].filter(Boolean).join(" · "),
      totalUsd: g.totalUsd,
      costs: g.costs,
    }));
  }
  if (!events) return null;
  return costsByLeg(trip, costs, events, timeZone).map((g) => ({
    key: g.leg.key,
    title: g.leg.title,
    sub: [legWhen(g, timeZone), g.costs.length ? count(g.costs.length) : "no costs"].filter(Boolean).join(" · "),
    kind: g.leg.kind,
    totalUsd: g.totalUsd,
    costs: g.costs.map((x) => x.cost),
  }));
}

// One cost's ⋯ menu: change it, see its receipt, remove it.
function RowMenu({ items }: { items: { label: string; onClick: () => void; bad?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!items.length) return <span />;
  return (
    <div className="dk-menu" ref={ref}>
      <button type="button" className="dk-menu-btn" aria-label="Change, see the receipt or remove" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>⋯</button>
      {open ? (
        <div className="dk-menu-pop" role="menu">
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" className={it.bad ? "bad" : ""} onClick={() => { setOpen(false); it.onClick(); }}>{it.label}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function CostsSection({
  trip,
  costs,
  events,
  timeZone,
  view,
  onView,
  canWrite,
  canOverride,
  onEdit,
  onRemove,
  onRemoveMany,
  onReceipt,
}: {
  trip: BoardTrip;
  costs: TripCost[];
  events: TripEvent[] | null;
  timeZone: string;
  view: CostView;
  onView: (v: CostView) => void;
  canWrite: boolean;
  canOverride: boolean;
  onEdit: (c: TripCost) => void;
  onRemove: (c: TripCost) => Promise<boolean>;
  onRemoveMany: (ids: string[]) => Promise<boolean>;
  onReceipt: (c: TripCost) => void;
}) {
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Costs on their way out: dimmed until the server says they're gone.
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const total = costs.reduce((s, c) => s + Number(c.amount_usd), 0);
  const groups = groupsFor(view, trip, costs, events, timeZone);

  // A different trip starts unfolded, with nothing ticked.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting the list's own state when the trip changes
    setFolded(new Set());
    setPicked(new Set());
    setSelecting(false);
  }, [trip.trip_id]);

  if (!costs.length) {
    return <div className="dk-empty">No costs on this trip yet.{canWrite ? " Add them with Add costs: several at once from the driver’s sheet, or copied from a past trip on this route." : ""}</div>;
  }

  const cats = costsByCategory(costs);
  const bar = [...cats.slice(0, 5), ...(cats.length > 5 ? [{ category: "_rest", totalUsd: cats.slice(5).reduce((s, g) => s + g.totalUsd, 0), costs: cats.slice(5).flatMap((g) => g.costs) }] : [])];

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const row = (c: TripCost) => {
    const items = [
      ...(canOverride ? [{ label: "Change", onClick: () => onEdit(c) }] : []),
      ...(c.receipt_path ? [{ label: "See the receipt", onClick: () => onReceipt(c) }] : []),
      ...(canWrite ? [{
        label: "Remove",
        bad: true,
        onClick: async () => {
          setRemoving((r) => new Set(r).add(c.id));
          // gone from the list by now, or kept: either way not on its way out
          await onRemove(c);
          setRemoving((r) => { const next = new Set(r); next.delete(c.id); return next; });
        },
      }] : []),
    ];
    const detail = [
      c.description,
      c.liters ? `${Number(c.liters).toLocaleString("en-US")} L at ${c.price_per_liter}` : null,
      c.receipt_ref ? `ref ${c.receipt_ref}` : null,
    ].filter(Boolean).join(" · ");
    return (
      <li key={c.id} className={"dk-row" + (selecting ? " sel" : "") + (removing.has(c.id) ? " going" : "")} aria-busy={removing.has(c.id) || undefined}>
        {selecting ? (
          <input type="checkbox" checked={picked.has(c.id)} onChange={() => setPicked((p) => toggle(p, c.id))} aria-label={`Select ${catName(c.category)}, ${dayMonth(c.incurred_on)}, ${m2(c.amount, c.currency)}`} />
        ) : null}
        <span className="dk-date">{dayMonth(c.incurred_on)}</span>
        <span className="dk-what">
          <b>{catName(c.category)}</b>{c.location ? ` · ${c.location}` : ""}
          {c.is_empty_return ? <span className="pill violet">empty return</span> : null}
          {c.receipt_path ? (
            <svg className="dk-clip" role="img" aria-label="Receipt attached" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 11.5l-8.6 8.6a5 5 0 01-7.1-7.1l8.6-8.6a3.3 3.3 0 014.7 4.7l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9" /></svg>
          ) : null}
          {detail ? <span className="dk-sub">{detail}</span> : null}
        </span>
        <span className="dk-paid">{c.paid_by ? PAID_BY[c.paid_by] ?? lab(c.paid_by) : "—"}</span>
        <span className="dk-native">{c.currency !== "USD" ? m2(c.amount, c.currency) : ""}</span>
        <span className="dk-usd">{m2(c.amount_usd)}</span>
        {selecting ? <span /> : <RowMenu items={items} />}
      </li>
    );
  };

  return (
    <div className="dk-costs">
      <div className="dk-tools">
        <div className="dk-views" role="group" aria-label="Group costs by">
          <span className="dk-views-k">Group by</span>
          {COST_VIEWS.map((v) => (
            <button key={v.key} type="button" title={v.title} className={"chip" + (view === v.key ? " on" : "")} aria-pressed={view === v.key} onClick={() => onView(v.key)}>{v.label}</button>
          ))}
        </div>
        {canWrite ? (
          selecting ? (
            <div className="dk-selbar">
              <span>{picked.size} selected</span>
              <button type="button" className="act sm" onClick={() => setPicked(picked.size === costs.length ? new Set() : new Set(costs.map((c) => c.id)))}>{picked.size === costs.length ? "None" : "All"}</button>
              <button type="button" className="act sm bad" disabled={!picked.size || removing.size > 0} onClick={async () => {
                const ids = [...picked];
                setRemoving(new Set(ids));
                const ok = await onRemoveMany(ids);
                setRemoving(new Set());
                if (ok) { setPicked(new Set()); setSelecting(false); }
              }}>{removing.size ? "Removing…" : `Remove ${picked.size || ""}`}</button>
              <button type="button" className="act sm" onClick={() => { setSelecting(false); setPicked(new Set()); }}>Done</button>
            </div>
          ) : (
            <button type="button" className="act sm" onClick={() => setSelecting(true)}>Select</button>
          )
        ) : null}
      </div>

      <div className="dk-catbar">
        <div className="dk-catbar-track" aria-hidden="true">
          {bar.map((g, i) => <span key={g.category} style={{ width: `${total > 0 ? (g.totalUsd / total) * 100 : 0}%`, background: BAR[i] }} />)}
        </div>
        <ul className="dk-catbar-key" aria-label="Where the money went">
          {bar.map((g, i) => (
            <li key={g.category}>
              <i style={{ background: BAR[i] }} aria-hidden="true" />
              {g.category === "_rest" ? `${cats.length - 5} others` : catName(g.category)} <b>{share(g.totalUsd, total)}</b> · {m2(g.totalUsd)}
            </li>
          ))}
        </ul>
      </div>

      {!groups ? <LoadingRows rows={5} /> : (
        <div className="dk-groups">
          {groups.map((g) => {
            if (!g.title) return <ul key={g.key} className="dk-rows dk-card">{g.costs.map(row)}</ul>;
            const isFolded = folded.has(g.key) || !g.costs.length;
            return (
              <section key={g.key} className={"dk-card dk-group" + (g.kind ? " " + g.kind : "")} aria-label={g.title}>
                <button
                  type="button"
                  className="dk-group-head"
                  aria-expanded={g.costs.length ? !isFolded : undefined}
                  disabled={!g.costs.length}
                  onClick={() => setFolded((f) => toggle(f, g.key))}
                >
                  <span className="dk-caret" aria-hidden="true">{g.costs.length ? (isFolded ? "▸" : "▾") : ""}</span>
                  <span className="dk-group-t"><b>{g.title}</b><span>{g.sub}</span></span>
                  <span className="dk-group-amt"><b>{g.costs.length ? m2(g.totalUsd) : "—"}</b><span>{g.costs.length ? share(g.totalUsd, total) : ""}</span></span>
                </button>
                {!isFolded ? <ul className="dk-rows">{g.costs.map(row)}</ul> : null}
              </section>
            );
          })}
        </div>
      )}

      {view === "route" && groups ? (
        <p className="dk-hint">A cost goes under the place named on it; otherwise by its date against the border times in the trip&apos;s history.</p>
      ) : null}
      <div className="dk-total"><span>{count(costs.length)} on this trip</span><b>{m2(total)}</b></div>
    </div>
  );
}
