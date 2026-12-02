import { dayIn, m2, n2, today } from "@/lib/format";
import { Letterhead, useCompany } from "@/lib/components/Company";
import { t, catLabel, printDate, statusLabel, type PrintLang } from "@/lib/print/translations";
import type { BoardTrip, TripAllocation, TripCost } from "@/lib/types";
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
export function TripLedgerBody({
  trip,
  costs,
  allocations = [],
  lang,
  slim = false,
}: {
  trip: BoardTrip;
  costs: TripCost[];
  allocations?: TripAllocation[];
  lang: PrintLang;
  slim?: boolean;
}) {
  const timeZone = useCompanyTimeZone();
  const company = useCompany();
  const total = costs.reduce((s, c) => s + Number(c.amount_usd), 0);
  const statement = buildTripStatement(allocations, costs);
  const where = trip.origin && trip.destination ? `${trip.origin} → ${trip.destination}` : trip.route;
  const borders = (trip.borders ?? []).filter(Boolean);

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
          {costs.length ? costs.map((c) => (
            <tr key={c.id}>
              <td className="nowrap">{printDate(lang, c.incurred_on)}</td>
              <td>{catLabel(lang, c.category)}{c.is_empty_return ? ` (${t(lang, "empty_return_tag")})` : ""}</td>
              <td>{c.description || "—"}{c.location ? " · " + c.location : ""}</td>
              <td>{c.currency}</td>
              <td className="num">{c.currency !== "USD" ? n2(c.amount) : "—"}</td>
              <td className="num">{n2(c.amount_usd)}</td>
            </tr>
          )) : (
            <tr><td colSpan={6} style={{ textAlign: "center", color: "#555" }}>{t(lang, "no_costs")}</td></tr>
          )}
        </tbody>
      </table>
      <div className="totals">
        <div><span>{t(lang, "revenue")}</span><span>{m2(trip.revenue_usd)}</span></div>
        <div><span>{t(lang, "total_costs")}</span><span>{m2(total)}</span></div>
        <div className="due"><span>{t(lang, "margin")}</span><span>{m2(Number(trip.revenue_usd) - total)}</span></div>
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
