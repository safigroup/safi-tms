import { earnedUsd, m2 } from "@/lib/format";
import type { BoardTrip } from "@/lib/types";

const RUNNING = new Set(["draft", "allocated", "loading", "in_transit", "at_border"]);

// Revenue, costs and margin for one trip, side by side -- "so far" while
// the trip is still running, since more costs are on their way. The Cost
// docket adds the trip's funds: what was allocated, against every cost.
export function MoneyStrip({ trip, funds }: { trip: BoardTrip; funds?: { allocated: number; balance: number } | null }) {
  const running = RUNNING.has(trip.status);
  const margin = Number(trip.margin_usd || 0);
  return (
    <div className="money-strip">
      <div>
        <span className="k">Revenue</span>
        <span className="v">{m2(earnedUsd(trip))}</span>
        {Number(trip.extras_usd) > 0 ? <span className="n">incl. {m2(trip.extras_usd)} extras</span> : null}
      </div>
      <div>
        <span className="k">{running ? "Costs so far" : "Costs"}</span>
        <span className="v">{m2(trip.cost_usd)}</span>
        <span className="n">{trip.cost_entries} cost{trip.cost_entries === 1 ? "" : "s"}</span>
      </div>
      <div>
        <span className="k">{running ? "Margin so far" : "Margin"}</span>
        {/* With nothing spent yet, the margin would read as 100%. */}
        {trip.cost_entries ? (
          <>
            <span className={"v " + (margin >= 0 ? "pos" : "neg")}>{m2(margin)}</span>
            <span className="n">{trip.margin_pct != null ? `${trip.margin_pct}%` : "—"}</span>
          </>
        ) : (
          <>
            <span className="v">—</span>
            <span className="n">no costs yet</span>
          </>
        )}
      </div>
      {funds && funds.allocated > 0 ? (
        <div>
          <span className="k">Trip funds</span>
          <span className={"v " + (funds.balance < 0 ? "neg" : "")}>{funds.balance < 0 ? "−" : ""}{m2(Math.abs(funds.balance))}</span>
          <span className="n">{funds.balance < 0 ? "over" : "left of"} {m2(funds.allocated)} given</span>
        </div>
      ) : null}
    </div>
  );
}
