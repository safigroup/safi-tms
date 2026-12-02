"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { durationLabel, m0, m2, today } from "@/lib/format";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { LoadingRows, PageLoading } from "@/lib/components/Loading";
import { PageBand, type BandFig } from "@/lib/components/PageBand";
import { kpi, pctDelta, ptsDelta } from "@/lib/components/bandFigs";
import { MonthlyChart } from "@/lib/components/MonthlyChart";
import {
  AGING,
  STAGES,
  monthToDate,
  needsAttention,
  readyToInvoice,
  receivables,
  tripCounts,
  tripMoney,
  type Period,
} from "@/lib/dashboard/summary";
import {
  SPANS,
  borderWaits,
  lastMonths,
  marginByRoute,
  monthlyMoney,
  profitByTruck,
  spanLabel,
  truckUse,
  type Month,
  type TripCrossing,
} from "@/lib/dashboard/trends";
import type { BootstrapPayload } from "@/lib/types";

// Mirrors CAN_SEE_FINANCE_OVERVIEW (lib/auth/permissions.ts); the
// collections endpoint enforces it.
const FINANCE_ROLES = ["owner", "admin", "finance"];
const ATTENTION_SHOWN = 8;
const INVOICE_ITEMS_SHOWN = 6;

type Collections = { current: number; previous: number; missingRates: string[] };
export default function OverviewPage() {
  const router = useRouter();
  // Months and "today" are the company's calendar, the same one trip dates
  // are entered in -- not UTC, and not the viewer's own clock.
  const timeZone = useCompanyTimeZone();
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [day, setDay] = useState("");
  const [collections, setCollections] = useState<Collections | null>(null);
  const [span, setSpan] = useState<number>(6);
  const [crossings, setCrossings] = useState<TripCrossing[] | null>(null);
  const [running, setRunning] = useState<Record<string, number> | null>(null);

  async function load() {
    const res = await fetch("/api/bootstrap");
    if (res.status === 401) return router.push("/login");
    if (!res.ok) return setError("Couldn't load — try refreshing.");
    const payload: BootstrapPayload = await res.json();
    const todayIso = today(timeZone);
    setData(payload);
    setLoadedAt(Date.now());
    setDay(todayIso);
    setError(payload.fetchErrors.length ? `Couldn't load ${payload.fetchErrors.join(", ")}.` : null);
    if (FINANCE_ROLES.includes(payload.role)) {
      const { current, previous } = monthToDate(todayIso);
      const qs = new URLSearchParams({ from: current.from, to: current.to, prevFrom: previous.from, prevTo: previous.to });
      const c = await fetch(`/api/dashboard/collections?${qs}`);
      if (c.ok) setCollections(await c.json());
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- standard fetch-on-mount
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally mount-once
  }, []);

  // Border crossings (everyone) and truck running costs (finance) for the
  // chosen span, refetched when it changes. A late answer for a span that's
  // no longer chosen is dropped.
  const role = data?.role;
  useEffect(() => {
    if (!day || !role) return;
    const months = lastMonths(day, span);
    const from = months[0].from;
    let current = true;
    fetch(`/api/dashboard/borders?from=${from}`)
      .then((r) => (r.ok ? r.json() : { crossings: [] }))
      .then((b) => { if (current) setCrossings(b.crossings); });
    if (FINANCE_ROLES.includes(role)) {
      fetch(`/api/dashboard/truck-costs?${new URLSearchParams({ from, to: day })}`)
        .then((r) => (r.ok ? r.json() : { byTruck: {} }))
        .then((b) => { if (current) setRunning(b.byTruck); });
    }
    return () => { current = false; };
  }, [day, span, role]);

  if (error && !data) return <div className="note bad">{error}</div>;
  if (!data) return <PageLoading kicker="Overview" figs={5} body="dashboard" />;

  const finance = FINANCE_ROLES.includes(data.role);
  const { current, previous } = monthToDate(day);
  const attention = needsAttention(data.board, loadedAt);

  return (
    <>
      {error ? <div className="note bad">{error}</div> : null}
      <PageBand
        kicker="Overview"
        title={`${monthName(current.from)} so far`}
        sub={`${current.label}, compared with ${previous.label}`}
        figs={finance ? financeFigs(data, current, previous, collections) : opsFigs(data, current, previous, timeZone)}
      />

      <div className="dash-grid">
        <section className="panel dash-wide">
          <div className="panel-head">
            <h2>Trips by stage</h2>
            <Link className="act" href="/board">Open Board</Link>
          </div>
          <div className="stage-row">
            {STAGES.map((s) => {
              const n = data.board.filter(s.match).length;
              return (
                <Link key={s.key} href={`/board?filter=${s.filter}`} className={"stage" + (n ? "" : " zero")}>
                  <span className="stage-n">{n}</span>
                  <span className="stage-k">{s.label}</span>
                </Link>
              );
            })}
          </div>
        </section>

        <section className={"panel" + (finance ? "" : " dash-wide")}>
          <div className="panel-head">
            <h2>Needs attention</h2>
            <span className="r-min">{attention.length ? `${attention.length} item${attention.length > 1 ? "s" : ""}` : ""}</span>
          </div>
          <ul className="list link-list">
            {attention.length ? attention.slice(0, ATTENTION_SHOWN).map((a) => (
              <li key={a.trip.trip_id + a.reason}>
                <Link className="link-row" href={`/board?trip=${a.trip.trip_id}`}>
                  <div>
                    <div className="r-no">{a.trip.trip_no}</div>
                    <div className="r-title" style={{ fontSize: 15 }}>{a.reason}</div>
                    <div className="r-sub">{a.trip.customer} · {a.trip.route}</div>
                  </div>
                  <span className={"pill " + a.severity}>{a.severity === "bad" ? "urgent" : "check"}</span>
                </Link>
              </li>
            )) : <li className="empty">Nothing needs attention right now.</li>}
          </ul>
          {attention.length > ATTENTION_SHOWN ? (
            <div className="panel-body"><Link className="act" href="/board">+{attention.length - ATTENTION_SHOWN} more on the Board</Link></div>
          ) : null}
        </section>

        {finance ? <ReadyToInvoice data={data} /> : null}
        {finance ? <Receivables data={data} /> : null}
      </div>

      <Trends
        data={data}
        months={lastMonths(day, span)}
        span={span}
        onSpan={setSpan}
        finance={finance}
        crossings={crossings}
        running={running}
        now={loadedAt}
      />
    </>
  );
}

// "November" for 2026-11-01.
function monthName(iso: string) {
  return new Date(iso + "T00:00:00Z").toLocaleString("en-US", { month: "long", timeZone: "UTC" });
}

function financeFigs(data: BootstrapPayload, current: Period, previous: Period, collections: Collections | null): BandFig[] {
  const now = tripMoney(data.board, current);
  const before = tripMoney(data.board, previous);
  const recv = receivables(data.ar, data.fx);
  return [
    kpi("revenue", "Revenue", m0(now.revenue), pctDelta(now.revenue, before.revenue, true), previous.label, `${now.trips} trip${now.trips === 1 ? "" : "s"} loaded`),
    kpi("costs", "Trip costs", m0(now.costs), pctDelta(now.costs, before.costs, false), previous.label),
    kpi(
      "margin",
      "Margin",
      now.marginPct === null ? "—" : `${now.marginPct.toFixed(1)}%`,
      ptsDelta(now.marginPct, before.marginPct),
      previous.label,
      m0(now.margin),
    ),
    kpi(
      "cash",
      "Cash collected",
      collections ? m0(collections.current) : "…",
      collections ? pctDelta(collections.current, collections.previous, true) : null,
      previous.label,
      collections?.missingRates.length ? `excludes ${collections.missingRates.join(", ")} (no rate on file)` : undefined,
    ),
    {
      ...kpi(
        "overdue",
        "Overdue receivables",
        m0(recv.overdueTotal),
        null,
        undefined,
        recv.overdueCount ? `${recv.overdueCount} invoice${recv.overdueCount === 1 ? "" : "s"} · oldest ${recv.oldestDays} days` : "nothing overdue",
      ),
      tone: recv.overdueTotal > 0 ? "bad" : undefined,
    },
  ];
}

function opsFigs(data: BootstrapPayload, current: Period, previous: Period, timeZone: string): BandFig[] {
  const now = tripCounts(data.board, current, timeZone);
  const before = tripCounts(data.board, previous, timeZone);
  const rolling = data.board.filter((t) => ["loading", "in_transit", "at_border"].includes(t.status));
  const late = rolling.filter((t) => t.over_target);
  return [
    kpi("loaded", "Trips loaded", String(now.loaded), pctDelta(now.loaded, before.loaded, true), previous.label),
    kpi("delivered", "Trips delivered", String(now.delivered), pctDelta(now.delivered, before.delivered, true), previous.label),
    kpi("rolling", "On the road now", String(rolling.length)),
    { ...kpi("late", "Late now", String(late.length), null, undefined, late.length ? late.map((t) => t.trip_no).join(", ") : "all on schedule"), tone: late.length ? "bad" : undefined },
  ];
}

function ReadyToInvoice({ data }: { data: BootstrapPayload }) {
  const ready = readyToInvoice(data.billable);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Ready to invoice</h2>
        <Link className="act" href="/billing">Open Billing</Link>
      </div>
      <div className="d-sec">
        <div className="dash-figure">{m0(ready.total)}</div>
        <div className="r-sub">
          {ready.items.length
            ? `${ready.items.length} milestone${ready.items.length === 1 ? "" : "s"} on ${ready.trips} trip${ready.trips === 1 ? "" : "s"} can be invoiced now`
            : "Nothing can be invoiced right now."}
        </div>
      </div>
      {ready.items.length ? (
        <ul className="list link-list">
          {ready.items.slice(0, INVOICE_ITEMS_SHOWN).map((i) => (
            <li key={i.trip_id + i.label}>
              <Link className="link-row" href={`/billing?trip=${i.trip_id}`}>
                <div>
                  <div className="r-no">{i.trip_no}</div>
                  <div className="r-title" style={{ fontSize: 15 }}>{i.customer}</div>
                  <div className="r-sub">{i.label}</div>
                </div>
                <div className="r-amt">{m0(i.amount)}</div>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Receivables({ data }: { data: BootstrapPayload }) {
  const recv = receivables(data.ar, data.fx);
  const max = Math.max(0, ...recv.buckets.map((b) => b.amount));
  return (
    <section className="panel dash-wide">
      <div className="panel-head">
        <h2>Receivables</h2>
        <span className="r-min">{m0(recv.total)} unpaid</span>
      </div>
      <div className="recv">
        <div className="aging">
          {AGING.map((a) => {
            const b = recv.buckets.find((x) => x.key === a.key)!;
            return (
              <div key={a.key} className="aging-row" title={`${a.label}: ${m2(b.amount)} across ${b.count} invoice${b.count === 1 ? "" : "s"}`}>
                <span className="aging-k">{a.label}</span>
                <span className="aging-track">
                  {b.amount > 0 ? <span className="aging-bar" style={{ width: `${(b.amount / max) * 100}%` }} /> : null}
                </span>
                <span className="aging-v">{m0(b.amount)}</span>
              </div>
            );
          })}
        </div>
        <div>
          <div className="dash-sub">Who owes the most</div>
          {recv.topCustomers.length ? (
            <ul className="list" style={{ maxHeight: "none" }}>
              {recv.topCustomers.map((c) => (
                <li key={c.customer}>
                  <div>
                    <div className="r-title" style={{ fontSize: 15 }}>{c.customer}</div>
                    <div className="r-sub">
                      {c.invoices} invoice{c.invoices === 1 ? "" : "s"}{c.overdue > 0 ? ` · ${m0(c.overdue)} overdue` : ""}
                    </div>
                  </div>
                  <div className="r-amt">{m0(c.total)}</div>
                </li>
              ))}
            </ul>
          ) : <div className="empty">No unpaid invoices.</div>}
        </div>
      </div>
      {recv.missingRates.length ? (
        <div className="panel-body"><div className="note warn" style={{ marginBottom: 0 }}>Invoices in {recv.missingRates.join(", ")} aren&apos;t included: no exchange rate on file.</div></div>
      ) : null}
    </section>
  );
}

// ---- Trends -------------------------------------------------------------

function Trends({
  data, months, span, onSpan, finance, crossings, running, now,
}: {
  data: BootstrapPayload;
  months: Month[];
  span: number;
  onSpan: (n: number) => void;
  finance: boolean;
  crossings: TripCrossing[] | null;
  running: Record<string, number> | null;
  now: number;
}) {
  const from = months[0].from;
  const to = months[months.length - 1].to;
  return (
    <>
      <div className="dash-head trends-head">
        <h2>Trends</h2>
        <span className="r-mono">{spanLabel(months)}</span>
        <div className="chips trend-spans" role="group" aria-label="Period">
          {SPANS.map((n) => (
            <button key={n} type="button" className={"chip" + (n === span ? " on" : "")} aria-pressed={n === span} onClick={() => onSpan(n)}>
              {n} months
            </button>
          ))}
        </div>
      </div>
      <div className="dash-grid">
        {finance ? <MonthlyChart title="Revenue and costs by month" rows={monthlyMoney(data.board, months)} /> : null}
        {finance ? <RouteMargins data={data} from={from} to={to} /> : null}
        {finance ? <TruckProfit data={data} running={running} from={from} to={to} /> : null}
        <BorderWaits data={data} crossings={crossings} from={from} to={to} now={now} />
        <TruckUse data={data} now={now} />
      </div>
    </>
  );
}

type BarRow = { key: string; title: string; sub: string; value: number; valueText: string; href?: string; pill?: string };

// Rows with one thin bar each, on a shared scale from a common baseline.
// A negative value (a loss) is drawn hatched and its figure marked.
function BarRows({ rows, empty }: { rows: BarRow[]; empty: string }) {
  if (!rows.length) return <div className="empty">{empty}</div>;
  const max = Math.max(0, ...rows.map((r) => Math.abs(r.value))) || 1;
  return (
    <ul className="list link-list bar-rows">
      {rows.map((r) => {
        const body = (
          <>
            <div className="bar-label">
              <div className="r-title" style={{ fontSize: 15 }}>{r.title}{r.pill ? <span className="pill warn">{r.pill}</span> : null}</div>
              <div className="r-sub">{r.sub}</div>
            </div>
            <span className="bar-track">
              {r.value !== 0 ? <span className={"bar" + (r.value < 0 ? " loss" : "")} style={{ width: `${(Math.abs(r.value) / max) * 100}%` }} /> : null}
            </span>
            <span className={"bar-v" + (r.value < 0 ? " neg" : "")}>{r.valueText}</span>
          </>
        );
        return (
          <li key={r.key}>
            {r.href ? <Link className="link-row bar-row" href={r.href}>{body}</Link> : <div className="bar-row">{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function RouteMargins({ data, from, to }: { data: BootstrapPayload; from: string; to: string }) {
  const routes = marginByRoute(data.board, from, to);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Margin by route</h2>
        <span className="r-min">trip revenue less trip costs</span>
      </div>
      <BarRows
        empty="No trips loaded in this period."
        rows={routes.map((r) => ({
          key: r.route_id,
          title: r.route,
          sub: `${plural(r.trips, "trip")} · ${m0(r.perTrip)} a trip${r.marginPct === null ? "" : ` · ${r.marginPct.toFixed(1)}%`}`,
          value: r.margin,
          valueText: m0(r.margin),
        }))}
      />
    </section>
  );
}

function TruckProfit({ data, running, from, to }: { data: BootstrapPayload; running: Record<string, number> | null; from: string; to: string }) {
  if (!running) {
    return (
      <section className="panel">
        <div className="panel-head"><h2>Profit per truck</h2></div>
        <LoadingRows rows={4} />
      </section>
    );
  }
  const { rows, tripsWithoutTruck } = profitByTruck(data.board, data.trucks, running, from, to);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Profit per truck</h2>
        <span className="r-min">trip margin less owning costs</span>
      </div>
      <BarRows
        empty="No trucks yet."
        rows={rows.map((r) => ({
          key: r.truck.id,
          title: `${r.truck.fleet_no} · ${r.truck.horse_reg}`,
          sub: `${plural(r.trips, "trip")} · ${m0(r.tripMargin)} trip margin · ${m0(r.running)} owning costs`,
          value: r.profit,
          valueText: m0(r.profit),
          href: `/reports?${new URLSearchParams({ truck: r.truck.id, from, to })}`,
        }))}
      />
      <div className="panel-body bar-note">
        Owning costs are maintenance, insurance, tyres and the like; what the truck cost to buy is left out (see its payback in the truck report).
        {tripsWithoutTruck ? ` ${plural(tripsWithoutTruck, "trip")} with no truck assigned ${tripsWithoutTruck === 1 ? "isn't" : "aren't"} counted.` : ""}
      </div>
    </section>
  );
}

function BorderWaits({ data, crossings, from, to, now }: { data: BootstrapPayload; crossings: TripCrossing[] | null; from: string; to: string; now: number }) {
  const timeZone = useCompanyTimeZone();
  if (!crossings) {
    return (
      <section className="panel">
        <div className="panel-head"><h2>Border waiting times</h2></div>
        <LoadingRows rows={4} />
      </section>
    );
  }
  const borders = borderWaits(crossings, data.board, from, to, now, timeZone);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Border waiting times</h2>
        <span className="r-min">arrival to clearance, average</span>
      </div>
      <BarRows
        empty="No border crossings logged in this period."
        rows={borders.map((b) => ({
          key: b.border,
          title: b.border,
          sub: b.crossings
            ? `${plural(b.crossings, "crossing")} · longest ${durationLabel(b.longestHours! * 3_600_000)}`
            : "No crossings cleared in this period",
          value: b.avgHours ?? 0,
          valueText: b.avgHours === null ? "—" : durationLabel(b.avgHours * 3_600_000),
          pill: b.waitingNow ? `${b.waitingNow} waiting, ${durationLabel(b.longestNowHours! * 3_600_000)}` : undefined,
        }))}
      />
    </section>
  );
}

function TruckUse({ data, now }: { data: BootstrapPayload; now: number }) {
  const use = truckUse(data.board, data.trucks, now);
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Trucks</h2>
        <span className="r-min">right now · {plural(use.active, "active truck")}</span>
      </div>
      <div className="truck-use">
        <div><span className="stage-n">{use.onTrip.length}</span><span className="stage-k">On a trip</span></div>
        <div><span className="stage-n">{use.booked.length}</span><span className="stage-k">Booked</span></div>
        <div><span className="stage-n">{use.free.length}</span><span className="stage-k">Free</span></div>
      </div>
      {use.free.length ? (
        <ul className="list" style={{ maxHeight: "none" }}>
          {use.free.map((f) => (
            <li key={f.truck.id}>
              <div>
                <div className="r-title" style={{ fontSize: 15 }}>{f.truck.fleet_no} · {f.truck.horse_reg}</div>
                <div className="r-sub">{f.lastTrip ? `Last trip ${f.lastTrip}, delivered ${day(f.since!)}` : "No trips yet"}</div>
              </div>
              <div className="r-amt">{f.days === null ? "—" : f.days === 0 ? "today" : `${f.days} day${f.days === 1 ? "" : "s"} free`}</div>
            </li>
          ))}
        </ul>
      ) : <div className="empty">Every active truck is on a trip or booked.</div>}
    </section>
  );
}
