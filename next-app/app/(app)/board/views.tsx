"use client";

import { m0, waitLabel } from "@/lib/format";
import { ago } from "./notes";
import { nextStep, papersDue, timingLabel, whereNow, type NextStep } from "@/lib/trips/nextStep";
import { STATUS_PILL } from "@/lib/trips/status";
import type { BillingWork } from "@/lib/billing/work";
import type { BoardTrip } from "@/lib/types";

// The Board's two ways of showing trips: a compact table (office) and
// columns by stage (dispatch). Both open a trip in the panel beside them.

export type RowContext = {
  work: BillingWork;
  pending: Map<string, string[]>;
  timeZone: string;
  now: number;
  // What's still owed on each trip's invoices, by trip number ("USD 2,385").
  unpaid: Map<string, string>;
};

// The latest note on a trip still on the go, cut to a line.
function LatestNote({ trip, now }: { trip: BoardTrip; now: number }) {
  if (!trip.latest_note || !trip.latest_note_at || ["invoiced", "closed"].includes(trip.status)) return null;
  const text = trip.latest_note.length > 70 ? trip.latest_note.slice(0, 68).trimEnd() + "…" : trip.latest_note;
  return <div className="bt-note" title={trip.latest_note}>“{text}” · {ago(trip.latest_note_at, now)}</div>;
}

export const statusLabel = (s: string) => {
  const t = s.replace(/_/g, " ");
  return t === "pod received" ? "POD received" : t === "draft" ? "planned" : t;
};

function NextCell({ step, unpaid }: { step: NextStep; unpaid?: string }) {
  return (
    <div className={"bt-next " + step.tone}>
      <span>{step.label}</span>
      {unpaid ? <span className="bt-sub warn">{unpaid} unpaid, still followed up in Billing</span> : step.hint ? <span className="bt-sub">{step.hint}</span> : null}
    </div>
  );
}

// Ticking trips to close together (Ready to close).
export type TripPicks = {
  picked: Set<string>;
  onToggle: (id: string) => void;
  onAll: (ids: string[]) => void;
};

function Where({ trip, ctx }: { trip: BoardTrip; ctx: RowContext }) {
  const papers = papersDue(trip, ctx.pending);
  const waiting = trip.status === "at_border" && trip.last_border_at ? waitLabel(trip.last_border_at, ctx.now) : null;
  return (
    <>
      <div className="bt-where">
        <span className={"pill " + (STATUS_PILL[trip.status] || "grey")}>{statusLabel(trip.status)}</span>
        <span>{whereNow(trip, ctx.timeZone)}{waiting ? ` · ${waiting}` : ""}</span>
      </div>
      {papers.length ? (
        <div className="bt-sub warn">{papers.length} paper{papers.length === 1 ? "" : "s"} to come</div>
      ) : null}
      <LatestNote trip={trip} now={ctx.now} />
    </>
  );
}

function Margin({ trip }: { trip: BoardTrip }) {
  if (!trip.cost_entries) return <span className="bt-sub">no costs yet</span>;
  const m = Number(trip.margin_usd || 0);
  return (
    <>
      <div className={"bt-num " + (m >= 0 ? "pos" : "neg")}>{m0(m)}</div>
      <div className="bt-sub">{trip.margin_pct != null ? `${trip.margin_pct}%` : "—"}</div>
    </>
  );
}

const truckLine = (t: BoardTrip) => [t.fleet_no, t.horse_reg].filter(Boolean).join(" · ") || "No truck yet";

export function TripTable({
  rows,
  selected,
  onSelect,
  onPeek,
  ctx,
  emptyText,
  pick,
}: {
  rows: BoardTrip[];
  selected: string | null;
  onSelect: (id: string) => void;
  onPeek: (id: string) => void;
  ctx: RowContext;
  emptyText: string;
  pick?: TripPicks;
}) {
  const allPicked = !!pick && rows.length > 0 && rows.every((t) => pick.picked.has(t.trip_id));
  return (
    <div className="bt-wrap">
      <table className="bt-table">
        <thead>
          <tr>
            {pick ? (
              <th scope="col" className="bt-pick">
                <input
                  type="checkbox"
                  aria-label={allPicked ? "Untick all" : "Tick all"}
                  checked={allPicked}
                  onChange={() => pick.onAll(allPicked ? [] : rows.map((t) => t.trip_id))}
                />
              </th>
            ) : null}
            <th scope="col" className="bt-c-trip">Trip</th>
            <th scope="col" className="bt-truck">Truck &amp; driver</th>
            <th scope="col">Where</th>
            <th scope="col">Timing</th>
            <th scope="col" className="bt-c-next">Next</th>
            <th scope="col" className="bt-r">Margin</th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? rows.map((t) => {
            const timing = timingLabel(t);
            return (
              <tr
                key={t.trip_id}
                className={selected === t.trip_id ? "sel" : undefined}
                onClick={() => onSelect(t.trip_id)}
                onMouseEnter={() => onPeek(t.trip_id)}
              >
                {pick ? (
                  <td className="bt-pick" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`Tick ${t.trip_no}`}
                      checked={pick.picked.has(t.trip_id)}
                      onChange={() => pick.onToggle(t.trip_id)}
                    />
                  </td>
                ) : null}
                <td data-label="Trip">
                  {/* The row opens the trip; the button is there for the
                      keyboard and screen readers. */}
                  <button type="button" className="bt-open" onClick={(e) => { e.stopPropagation(); onSelect(t.trip_id); }} onFocus={() => onPeek(t.trip_id)} aria-current={selected === t.trip_id ? "true" : undefined}>
                    {t.trip_no}
                  </button>
                  <div className="bt-cust">{t.customer}</div>
                  <div className="bt-sub">{t.origin} → {t.destination}</div>
                  <div className="bt-sub bt-truck-inline">{truckLine(t)}{t.driver ? ` · ${t.driver}` : ""}</div>
                </td>
                <td data-label="Truck & driver" className="bt-truck">
                  <div>{truckLine(t)}</div>
                  <div className="bt-sub">{[t.trailer_reg ? `Trailer ${t.trailer_reg}` : null, t.driver].filter(Boolean).join(" · ") || "—"}</div>
                </td>
                <td data-label="Where"><Where trip={t} ctx={ctx} /></td>
                <td data-label="Timing" className={timing ? undefined : "bt-blank"}>
                  {timing ? <div className={"bt-nowrap" + (timing.late ? " bt-late" : "")}>{timing.text}</div> : <div className="bt-sub">—</div>}
                  {timing && t.planned_eta ? <div className="bt-sub bt-nowrap">ETA {etaLabel(t.planned_eta)}</div> : null}
                </td>
                <td data-label="Next"><NextCell step={nextStep(t, ctx.work)} unpaid={t.status === "invoiced" ? ctx.unpaid.get(t.trip_no) : undefined} /></td>
                <td data-label="Margin" className="bt-r"><Margin trip={t} /></td>
              </tr>
            );
          }) : (
            <tr className="bt-empty"><td colSpan={pick ? 7 : 6}>{emptyText}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function etaLabel(day: string) {
  const [, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

// Stages left to right, as a trip moves. Closed trips aren't shown.
export const STAGES: { key: string; label: string; has: (t: BoardTrip) => boolean }[] = [
  { key: "planned", label: "Planned", has: (t) => t.status === "draft" || t.status === "allocated" },
  { key: "loading", label: "Loading", has: (t) => t.status === "loading" },
  { key: "road", label: "On the road", has: (t) => t.status === "in_transit" },
  { key: "border", label: "At a border", has: (t) => t.status === "at_border" },
  { key: "delivered", label: "Delivered", has: (t) => t.status === "delivered" },
  { key: "bill", label: "Ready to bill", has: (t) => t.status === "pod_received" },
  { key: "close", label: "Ready to close", has: (t) => t.status === "invoiced" },
];

export function StageBoard({
  trips,
  selected,
  onSelect,
  onPeek,
  ctx,
}: {
  trips: BoardTrip[];
  selected: string | null;
  onSelect: (id: string) => void;
  onPeek: (id: string) => void;
  ctx: RowContext;
}) {
  return (
    <div className="sb-wrap">
      <div className="sb-cols">
        {STAGES.map((s) => {
          const ts = trips.filter(s.has);
          return (
            <section key={s.key} className="sb-col" aria-labelledby={`sb-${s.key}`}>
              <h3 id={`sb-${s.key}`} className="sb-head">
                <span>{s.label}</span>
                <span className="sb-count">{ts.length}</span>
              </h3>
              <ul className="sb-cards">
                {ts.length ? ts.map((t) => {
                  const step = nextStep(t, ctx.work);
                  const timing = timingLabel(t);
                  const waiting = t.status === "at_border" && t.last_border_at ? waitLabel(t.last_border_at, ctx.now) : null;
                  return (
                    <li key={t.trip_id}>
                      <button
                        type="button"
                        className={"sb-card" + (selected === t.trip_id ? " sel" : "")}
                        onClick={() => onSelect(t.trip_id)}
                        onMouseEnter={() => onPeek(t.trip_id)}
                        onFocus={() => onPeek(t.trip_id)}
                        aria-current={selected === t.trip_id ? "true" : undefined}
                      >
                        <span className="sb-top">
                          <span className="r-no">{t.trip_no}</span>
                          {timing?.late ? <span className="pill bad">{timing.text}</span> : null}
                        </span>
                        <span className="sb-cust">{t.customer}</span>
                        <span className="bt-sub">{t.origin} → {t.destination}</span>
                        <span className="bt-sub">{truckLine(t)}{t.driver ? ` · ${t.driver}` : ""}</span>
                        {t.status === "at_border" || t.status === "in_transit" ? (
                          <span className="bt-sub">{whereNow(t, ctx.timeZone)}{waiting ? ` · ${waiting}` : ""}</span>
                        ) : null}
                        <LatestNote trip={t} now={ctx.now} />
                        <span className={"sb-next " + step.tone}>Next: {step.label}</span>
                      </button>
                    </li>
                  );
                }) : <li className="sb-none">None</li>}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
