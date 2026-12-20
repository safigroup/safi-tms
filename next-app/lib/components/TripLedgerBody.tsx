import { Fragment } from "react";
import { dayIn, earnedUsd, m2, n2, today } from "@/lib/format";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { t, catLabel, printDate, printSpan, statusLabel, type PrintLang } from "@/lib/print/translations";
import type { BoardTrip, TripAllocation, TripCost, TripEvent } from "@/lib/types";
import { costsByCategory, costsByDay, costsByLeg, legTitle, type LegGroup } from "@/lib/trips/legs";
import { buildTripStatement } from "@/lib/tripStatement";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";

// The inner content of a trip's printed ledger -- everything but the
// #sheet portal/afterprint wiring, which differs between its two callers:
// Docket prints exactly one of these on its own, while a truck report
// prints the summary report followed by one of these per trip (see
// ReportPrintSheet), each starting on its own page. `lang` only
// translates the fixed labels below -- trip.customer, trip.commodity,
// a cost's description, and every other piece of free text stay exactly
// as entered, in whatever language they were written.
// `slim` swaps the full letterhead for one line: inside a truck report the
// letterhead is already on its first page.
// "1 cost", "3 costs"; "1 coût", "3 coûts".
const costCount = (n: number, lang: PrintLang) => (lang === "fr" ? `${n} ${n <= 1 ? "coût" : "coûts"}` : `${n} ${n === 1 ? "cost" : "costs"}`);

// "10h", "1d 4h" -- "10 h", "1 j 4 h" in French.
function duration(ms: number, lang: PrintLang) {
  const h = Math.max(0, Math.floor(ms / 3_600_000));
  const d = Math.floor(h / 24);
  const fr = lang === "fr";
  if (d === 0) return fr ? `${h}\u00a0h` : `${h}h`;
  return fr ? `${d}\u00a0j ${h % 24}\u00a0h` : `${d}d ${h % 24}h`;
}

// When the truck was on a stretch, or at a border and for how long.
function legWhen(g: LegGroup, lang: PrintLang, timeZone: string) {
  const l = g.leg;
  const day = dayIn(timeZone);
  if (l.kind === "road") {
    if (l.fromDay && l.toDay) return printSpan(lang, l.fromDay, l.toDay);
    return l.fromDay ? printDate(lang, l.fromDay) : "";
  }
  if (l.kind === "border") {
    if (!l.arrivedAt) return t(lang, "no_border_times");
    const a = day(l.arrivedAt);
    if (!l.clearedAt || l.clearedAt === l.arrivedAt) return printDate(lang, a);
    return `${printSpan(lang, a, day(l.clearedAt))} · ${duration(new Date(l.clearedAt).getTime() - new Date(l.arrivedAt).getTime(), lang)} ${t(lang, "at_the_border")}`;
  }
  return "";
}

export function TripLedgerBody({
  trip,
  costs,
  allocations = [],
  lang,
  slim = false,
  group,
  events = [],
}: {
  trip: BoardTrip;
  costs: TripCost[];
  allocations?: TripAllocation[];
  lang: PrintLang;
  slim?: boolean;
  // The costs as the Cost docket shows them: as logged (the default), under
  // each day, under each stretch of road (with the trip's border times in
  // `events`, see lib/trips/legs.ts), or under each type of cost.
  group?: "day" | "route" | "category";
  events?: TripEvent[];
}) {
  const timeZone = useCompanyTimeZone();
  const company = useCompany();
  const total = costs.reduce((s, c) => s + Number(c.amount_usd), 0);
  const statement = buildTripStatement(allocations, costs);
  const where = trip.origin && trip.destination ? `${trip.origin} → ${trip.destination}` : trip.route;
  const borders = (trip.borders ?? []).filter(Boolean);

  const costRow = (c: TripCost) => (
    <tr key={c.id}>
      <td className="nowrap">{printDate(lang, c.incurred_on)}</td>
      <td>{catLabel(lang, c.category)}{c.is_empty_return ? ` (${t(lang, "empty_return_tag")})` : ""}</td>
      <td>{c.description || "—"}{c.location ? " · " + c.location : ""}</td>
      <td>{c.currency}</td>
      <td className="num">{c.currency !== "USD" ? n2(c.amount) : "—"}</td>
      <td className="num">{n2(c.amount_usd)}</td>
    </tr>
  );
  const routeGroups: LegGroup[] = group === "route" ? costsByLeg(trip, costs, events, timeZone) : [];
  const categoryGroups = group === "category" ? costsByCategory(costs) : [];
  const pct = (part: number) => (total > 0 ? `${Math.round((part / total) * 100)}${lang === "fr" ? "\u00a0" : ""}%` : "—");
  // "1,250 L · 1.21 per litre" for fuel that logged its litres.
  const litres = (g: { liters: number; litersUsd: number }) =>
    g.liters > 0 ? `${Math.round(g.liters).toLocaleString(lang === "fr" ? "fr-FR" : "en-US").replace(/\u202f/g, "\u00a0")}\u00a0L · ${n2(g.litersUsd / g.liters)} ${t(lang, "per_liter")}` : "";

  return (
    <>
      {slim ? (
        <div className="ih slim">
          <div className="co"><b>{company.name}</b></div>
          <div className="im"><b>{t(lang, "trip_ledger")}</b> · {trip.trip_no}</div>
        </div>
      ) : (
        <div className="ih">
          <Letterhead />
          <div className="im">
            <div className="big">{t(lang, "trip_ledger")}</div>
            {trip.trip_no}<br />{t(lang, "printed")} {printDate(lang, today(timeZone))}
          </div>
        </div>
      )}
      <div className="parties">
        <div>
          <h4>{t(lang, "trip")}</h4>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{trip.customer}</div>
          <div style={{ fontSize: 12, color: "#333" }}>
            {where}<br />
            {borders.length ? <>{t(lang, "via")} {borders.join(", ")}<br /></> : null}
            {trip.fleet_no ? <>{t(lang, "truck")} {trip.fleet_no}{trip.horse_reg ? " · " + trip.horse_reg : ""}<br /></> : null}
            {trip.trailer_reg ? <>{t(lang, "trailer")} {trip.trailer_reg}<br /></> : null}
            {trip.driver ? <>{t(lang, "driver")} {trip.driver}<br /></> : null}
            {trip.commodity ? <>{trip.commodity}{trip.tonnage ? " · " + trip.tonnage + " t" : ""}{trip.volume_cbm ? " · " + trip.volume_cbm + " m³" : ""}<br /></> : null}
            {trip.container_no ? <>{t(lang, "container")} {trip.container_no}<br /></> : null}
            {trip.agent_name ? <>{t(lang, "agent")} {trip.agent_name}</> : null}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <h4>{t(lang, "status")}</h4>
          <div style={{ fontSize: 13 }}>{statusLabel(lang, trip.status)}</div>
          <div style={{ fontSize: 12, color: "#333", marginTop: 8 }}>
            {trip.actual_load_date ? <>{t(lang, "loaded")} {printDate(lang, trip.actual_load_date)}<br /></> : null}
            {trip.actual_delivery_at ? <>{t(lang, "delivered")} {printDate(lang, dayIn(timeZone)(trip.actual_delivery_at))}</> : null}
          </div>
        </div>
      </div>
      {group === "route" && costs.length ? (
        <>
          <div className="sec-title lt-first">{t(lang, "along_route")}</div>
          <table className="lt lt-route">
            <thead>
              <tr>
                <th>{t(lang, "stretch")}</th>
                <th>{t(lang, "when")}</th>
                <th className="num">{t(lang, "costs_count")}</th>
                <th className="num">USD</th>
                <th className="num">{t(lang, "share")}</th>
              </tr>
            </thead>
            <tbody>
              {routeGroups.map((g) => (
                <tr key={g.leg.key} className={g.costs.length ? undefined : "lt-none"}>
                  <td>{legTitle(g.leg, lang)}</td>
                  <td>{legWhen(g, lang, timeZone) || "—"}</td>
                  <td className="num">{g.costs.length || "—"}</td>
                  <td className="num">{g.costs.length ? n2(g.totalUsd) : "—"}</td>
                  <td className="num">{g.costs.length && total > 0 ? `${Math.round((g.totalUsd / total) * 100)}${lang === "fr" ? "\u00a0" : ""}%` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="lt-note">{t(lang, "route_basis")}</p>
          <div className="sec-title lt-first">{t(lang, "costs_count")}</div>
        </>
      ) : null}
      {group === "category" && costs.length ? (
        <>
          <div className="sec-title lt-first">{t(lang, "by_category")}</div>
          <table className="lt lt-route">
            <thead>
              <tr>
                <th>{t(lang, "category")}</th>
                <th className="num">{t(lang, "costs_count")}</th>
                <th className="num">USD</th>
                <th className="num">{t(lang, "share")}</th>
              </tr>
            </thead>
            <tbody>
              {categoryGroups.map((g) => (
                <tr key={g.category}>
                  <td>{catLabel(lang, g.category)}{litres(g) ? <span style={{ color: "#555" }}> · {litres(g)}</span> : null}</td>
                  <td className="num">{g.costs.length}</td>
                  <td className="num">{n2(g.totalUsd)}</td>
                  <td className="num">{pct(g.totalUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="sec-title lt-first">{t(lang, "costs_count")}</div>
        </>
      ) : null}
      <table className="lt">
        <thead>
          <tr>
            <th>{t(lang, "date")}</th>
            <th>{t(lang, "category")}</th>
            <th>{t(lang, "description")}</th>
            <th>{t(lang, "currency")}</th>
            <th className="num">{t(lang, "amount")}</th>
            <th className="num">USD</th>
          </tr>
        </thead>
        <tbody>
          {!costs.length ? (
            <tr><td colSpan={6} style={{ textAlign: "center", color: "#555" }}>{t(lang, "no_costs")}</td></tr>
          ) : group === "day" ? costsByDay(costs).map((g) => (
            <Fragment key={g.day}>
              <tr className="lt-group">
                <td colSpan={5}>{printDate(lang, g.day)} <span>· {costCount(g.costs.length, lang)}</span></td>
                <td className="num">{n2(g.totalUsd)}</td>
              </tr>
              {g.costs.map(costRow)}
            </Fragment>
          )) : group === "category" ? categoryGroups.map((g) => (
            <Fragment key={g.category}>
              <tr className="lt-group">
                <td colSpan={5}>{catLabel(lang, g.category)} <span>· {costCount(g.costs.length, lang)}{litres(g) ? ` · ${litres(g)}` : ""}</span></td>
                <td className="num">{n2(g.totalUsd)}</td>
              </tr>
              {g.costs.map(costRow)}
            </Fragment>
          )) : group === "route" ? routeGroups.filter((g) => g.costs.length).map((g) => (
            <Fragment key={g.leg.key}>
              <tr className="lt-group">
                <td colSpan={5}>{legTitle(g.leg, lang)}{legWhen(g, lang, timeZone) ? <span> · {legWhen(g, lang, timeZone)}</span> : null}</td>
                <td className="num">{n2(g.totalUsd)}</td>
              </tr>
              {g.costs.map((x) => costRow(x.cost))}
            </Fragment>
          )) : costs.map(costRow)}
        </tbody>
      </table>
      <div className="totals">
        <div><span>{t(lang, "revenue")}</span><span>{m2(trip.revenue_usd)}</span></div>
        {Number(trip.extras_usd) > 0 ? <div><span>{t(lang, "extra_charges_agreed")}</span><span>{m2(trip.extras_usd)}</span></div> : null}
        <div><span>{t(lang, "total_costs")}</span><span>{m2(total)}</span></div>
        <div className="due"><span>{t(lang, "margin")}</span><span>{m2(earnedUsd(trip) - total)}</span></div>
      </div>
      {/* Only once money has been allocated -- without any, every cost
          would just read as an unexplained overspend. */}
      {allocations.length ? (
        <>
          <div className="sec-title">{t(lang, "balance_statement")}</div>
          <p className="sec-note">{t(lang, "funds_note")}</p>
          <table className="lt">
            <thead>
              <tr>
                <th>{t(lang, "date")}</th>
                <th>{t(lang, "entry")}</th>
                <th className="num">{t(lang, "debit")} USD</th>
                <th className="num">{t(lang, "credit")} USD</th>
                <th className="num">{t(lang, "balance")} USD</th>
              </tr>
            </thead>
            <tbody>
              {statement.rows.map((r) => (
                <tr key={r.kind + (r.kind === "allocation" ? r.allocation.id : r.cost.id)}>
                  <td className="nowrap">{printDate(lang, r.date)}</td>
                  <td>
                    {r.kind === "allocation"
                      ? <>{t(lang, "funds_allocated")}{r.allocation.description ? " — " + r.allocation.description : ""}{r.allocation.reference ? " · " + r.allocation.reference : ""}</>
                      : <>{catLabel(lang, r.cost.category)}{r.cost.description ? " — " + r.cost.description : ""}</>}
                  </td>
                  <td className="num">{r.debit ? n2(r.debit) : ""}</td>
                  <td className="num">{r.credit ? n2(r.credit) : ""}</td>
                  <td className="num" style={r.balance < 0 ? { color: "#B23A26" } : undefined}>{n2(r.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="totals">
            <div><span>{t(lang, "total_allocated")}</span><span>{m2(statement.allocated)}</span></div>
            <div><span>{t(lang, "total_spent")}</span><span>{m2(statement.spent)}</span></div>
            <div className="due">
              <span>{statement.balance < 0 ? t(lang, "overspent") : t(lang, "budget_remaining")}</span>
              <span>{m2(Math.abs(statement.balance))}</span>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
