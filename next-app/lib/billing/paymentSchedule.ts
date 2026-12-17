import "server-only";

export type Milestone = {
  seq: number;
  customer_id: string | null;
  label: string;
  pct: number;
  // The amount typed in Admin; null on rows saved before amounts existed.
  amount: number | null;
  requires_pod: boolean;
};

export type MilestoneDue = {
  seq: number;
  label: string;
  pct: number;
  amount_usd: number;
  requires_pod: boolean;
  raisable: boolean;
  blocked_reason?: "not_started" | "awaiting_pod";
};

const NOT_STARTED_STATUSES = new Set(["draft", "allocated"]);

// Resolves which of an org's payment_milestones (a customer's own rows if
// they have any -- fully overriding the default, not merged -- else the
// rows with customer_id null) still have money outstanding for one trip.
// Mirrors raise_invoice()'s own math exactly: cumulative percent through
// each milestone minus whatever's already been invoiced for the trip, so
// legacy pre-schedule invoices (milestone_seq null) or a schedule edited
// after some invoices were already raised are both handled correctly by
// amount alone -- no need to track which exact seq each past invoice
// corresponds to. This is the projection the UI uses to decide what to
// show; raise_invoice() re-validates everything itself server-side
// regardless, so a stale or manipulated client hint can't raise anything
// it shouldn't.
export function resolveMilestonesDue(
  allMilestones: Milestone[],
  trip: { customer_id: string; status: string; pod_in_hand: boolean; revenue_usd: number },
  alreadyInvoicedUsd: number,
): MilestoneDue[] {
  const own = allMilestones.filter((m) => m.customer_id === trip.customer_id);
  const schedule = (own.length ? own : allMilestones.filter((m) => m.customer_id === null))
    .slice()
    .sort((a, b) => a.seq - b.seq);

  // The share through each milestone comes from the amounts typed in Admin
  // when every row has one -- freight x amounts so far / all the amounts,
  // rounded once, so a trip whose freight is the schedule's total is billed
  // exactly what was typed -- and from the stored percentages (rounded to 2
  // decimals) otherwise. raise_invoice() does the same.
  const totalAmount = schedule.reduce((s, m) => s + Number(m.amount ?? 0), 0);
  const byAmount = totalAmount > 0 && schedule.every((m) => m.amount != null && Number(m.amount) > 0);

  const due: MilestoneDue[] = [];
  let cumPct = 0;
  let cumAmount = 0;
  // Advances after every milestone (skipped or not) so each amount is
  // relative to what raising the prior ones in this same list would have
  // left outstanding -- matching raise_invoice()'s own sequential math.
  // Using the fixed alreadyInvoicedUsd for every milestone instead would
  // make each one's amount overlap the others', so summing multiple
  // simultaneously-due milestones (e.g. the "Remaining" total) overcounts.
  // Takes the max with the running baseline, not cumTarget outright --
  // alreadyInvoicedUsd can already exceed an early milestone's own
  // target (e.g. the schedule was edited after it was invoiced under a
  // different percentage, or it was simply invoiced for less than its
  // slot); dropping straight to that milestone's smaller cumTarget would
  // "forget" money already invoiced past it, making a later, actually-
  // already-covered milestone look due again.
  let baseline = alreadyInvoicedUsd;
  for (const m of schedule) {
    cumPct += Number(m.pct);
    cumAmount += Number(m.amount ?? 0);
    const share = byAmount ? (trip.revenue_usd * cumAmount) / totalAmount : (trip.revenue_usd * cumPct) / 100;
    const cumTarget = Math.round(share * 100) / 100;
    const amount = Math.round((cumTarget - baseline) * 100) / 100;
    baseline = Math.max(baseline, cumTarget);
    if (amount <= 0.01) continue;

    const raisable = m.requires_pod ? trip.pod_in_hand : !NOT_STARTED_STATUSES.has(trip.status);
    due.push({
      seq: m.seq,
      label: m.label,
      pct: Number(m.pct),
      amount_usd: amount,
      requires_pod: m.requires_pod,
      raisable,
      blocked_reason: raisable ? undefined : m.requires_pod ? "awaiting_pod" : "not_started",
    });
  }
  return due;
}
