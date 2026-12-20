// A trip cost's categories, as trip_costs.category stores them, and the
// ones offered first when adding a cost: the most used at Safi.
export const CATS = [
  "fuel", "driver_advance", "driver_allowance", "border_fees", "customs_duty",
  "clearing_agent", "tolls", "weighbridge", "permits", "escort", "demurrage",
  "detention", "repairs", "tyres", "police", "other",
];
export const COMMON_CATS = ["border_fees", "fuel", "tolls", "police", "permits", "clearing_agent", "driver_allowance", "weighbridge"];

export const PAYERS: [string, string][] = [["office", "Office"], ["driver_float", "Driver float"], ["agent", "Agent"], ["card", "Card"]];
// Who paid, for the costs that can go in a cashbook account.
export const CASHBOOK_PAYERS = ["office", "agent", "card"];
