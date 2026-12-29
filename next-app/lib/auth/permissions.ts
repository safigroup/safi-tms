import "server-only";
import type { OrgRole } from "./getAuthedOrgContext";

// The permission matrix, in one place. Every mutating route checks one of
// these sets right after its getAuthedOrgContext() call -- see
// admin/users/[id]/reset-password/route.ts for the shape every other route
// follows.
export const CAN_MANAGE_TRIPS: ReadonlySet<OrgRole> = new Set(["owner", "admin", "ops"]);
export const CAN_MANAGE_BILLING: ReadonlySet<OrgRole> = new Set(["owner", "admin", "finance"]);
// Extra charges on a trip (detention, demurrage...) and the customer's OK
// for them: operations log them as they happen, finance as they bill.
// Raising their invoice stays CAN_MANAGE_BILLING.
export const CAN_RECORD_CHARGES: ReadonlySet<OrgRole> = new Set(["owner", "admin", "ops", "finance"]);
// Trip notes on the Board: everyone but viewers writes them; a note is
// removed by whoever wrote it, or an owner or admin.
export const CAN_WRITE_NOTES: ReadonlySet<OrgRole> = new Set(["owner", "admin", "ops", "finance"]);
// A trip's tracking link for its customer (Board -> Share tracking): made,
// changed and stopped by the same people who write notes.
export const CAN_SHARE_TRACKING: ReadonlySet<OrgRole> = new Set(["owner", "admin", "ops", "finance"]);
export const CAN_EDIT_FLEET: ReadonlySet<OrgRole> = new Set(["owner", "admin", "ops"]);
export const CAN_EDIT_COMMERCIAL: ReadonlySet<OrgRole> = new Set(["owner", "admin", "finance"]);
export const CAN_MANAGE_TEAM: ReadonlySet<OrgRole> = new Set(["owner", "admin"]);
// Retroactively editing an already-recorded trip or ledger entry -- a
// deliberately narrower gate than CAN_MANAGE_TRIPS (which still governs
// creating/deleting trip costs day-to-day); this is the "correct a
// mistake after the fact" power, not routine data entry.
export const CAN_OVERRIDE_RECORDS: ReadonlySet<OrgRole> = new Set(["owner", "admin"]);
// The company cashbook is the one area where even *seeing* data is gated:
// company-wide bank and cash balances aren't for operations staff or
// viewers. Checked on every /api/cashbook route, reads included.
export const CAN_USE_CASHBOOK: ReadonlySet<OrgRole> = new Set(["owner", "admin", "finance"]);
// The Overview's money sections (period revenue/costs/margin, cash
// collected, ready to invoice, receivables). Operations and viewers get
// the operational view of the same page.
export const CAN_SEE_FINANCE_OVERVIEW: ReadonlySet<OrgRole> = new Set(["owner", "admin", "finance"]);
// Driver salaries (truck costs of type driver_salary): what each person is
// paid. Anyone else's reports leave them out entirely -- with one driver
// per truck, a truck's owning costs would otherwise give the salary away
// -- and say so (TruckReport/CompareReport.salariesHidden).
export const CAN_SEE_SALARIES: ReadonlySet<OrgRole> = new Set(["owner", "admin", "finance"]);
// Quote requests from the company's public quote page (app/(app)/quotes):
// the people who price a load and the people who move it. What's on the
// public page (routes, "from" prices) is CAN_EDIT_COMMERCIAL's to change.
export const CAN_SEE_QUOTE_REQUESTS: ReadonlySet<OrgRole> = new Set(["owner", "admin", "finance", "ops"]);
