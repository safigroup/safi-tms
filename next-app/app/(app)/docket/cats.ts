// A trip cost's categories, as trip_costs.category stores them (the
// cost_category enum), and the ones offered first when adding a cost: the
// most used, Parking among them since it was split out of Other.
export const CATS = [
  "fuel", "driver_advance", "driver_allowance", "border_fees", "customs_duty",
  "clearing_agent", "tolls", "weighbridge", "permits", "escort", "demurrage",
  "detention", "repairs", "tyres", "police", "parking", "offloading",
  "tracking", "transfer_fees", "penalties", "other",
];
export const COMMON_CATS = ["border_fees", "fuel", "tolls", "driver_allowance", "repairs", "police", "parking", "clearing_agent", "weighbridge"];

export const PAYERS: [string, string][] = [["office", "Office"], ["driver_float", "Driver float"], ["agent", "Agent"], ["card", "Card"]];
// Who paid, for the costs that can go in a cashbook account.
export const CASHBOOK_PAYERS = ["office", "agent", "card"];
