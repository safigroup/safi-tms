// Reads the official diesel prices out of the text of a regulator's notice:
// EWURA's monthly cap prices for Tanzania (a table of towns: Petrol, Diesel,
// Kerosene) and ERB's pump price statements for Zambia (one national price,
// current and new). Pure and self-contained, so it can be checked against
// real notices on its own. A notice it can't read -- a scan, a new layout --
// returns an error, and the caller hands the PDF to Claude instead
// (lib/fuel/official.ts).

export type NoticePrice = { place: string; diesel: number };
export type ParsedNotice = { effectiveOn: string; prices: NoticePrice[] };
export type ParseResult = ParsedNotice | { error: string };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const monthNo = (name: string) => MONTHS.indexOf(name.toLowerCase()) + 1;
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const num = (s: string) => Number(s.replace(/,/g, ""));
const nextDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
const MONTH_RE = MONTHS.join("|");
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

// What diesel could plausibly cost a litre: beyond this, the notice was misread.
export const DIESEL_RANGE: Record<string, [number, number]> = { TZS: [1_000, 12_000], ZMW: [5, 120] };

// EWURA: the town table's rows ("174 Tunduma 3,789 4,107 4,452"), Diesel
// being whichever column the header names it; the date the caps apply from
// is in the notice's title ("EFFECTIVE WEDNESDAY, 2nd DECEMBER 2026").
export function parseEwura(text: string): ParseResult {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const flat = lines.join(" ");

  const eff = flat.match(new RegExp(`EFFECTIVE[^0-9]{0,40}?(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s+(${MONTH_RE})\\s*,?\\s*(\\d{4})`, "i"));
  if (!eff) return { error: "couldn't find the date the caps apply from" };
  const effectiveOn = iso(Number(eff[3]), monthNo(eff[2]), Number(eff[1]));

  const prices: NoticePrice[] = [];
  let dieselCol = -1;
  const row = /^(\d{1,3})\.?\s+(.+?)\s+((?:[\d,]+(?:\.\d+)?|-)(?:\s+(?:[\d,]+(?:\.\d+)?|-)){2,})$/;
  for (const line of lines) {
    // a header of the town table: its columns after the town
    const head = line.match(/(?:Town|Centres?)\s+((?:(?:Petrol|Diesel|Kerosene)\s*)+)$/i);
    if (head) {
      dieselCol = head[1].trim().split(/\s+/).findIndex((c) => /^diesel$/i.test(c));
      continue;
    }
    if (dieselCol < 0) continue;
    const m = line.match(row);
    if (!m) continue;
    const cols = m[3].split(/\s+/);
    const diesel = cols[dieselCol];
    if (!diesel || diesel === "-") continue;
    prices.push({ place: m[2].trim(), diesel: num(diesel) });
  }

  if (prices.length < 30) return { error: `found only ${prices.length} towns in the table` };
  if (!prices.some((p) => /^dar es salaam$/i.test(p.place))) return { error: "Dar es Salaam isn't in the table" };
  const [lo, hi] = DIESEL_RANGE.TZS;
  const odd = prices.filter((p) => !(p.diesel >= lo && p.diesel <= hi));
  if (odd.length) return { error: `${odd.length} town prices are out of range, such as ${odd[0].place} at ${odd[0].diesel}` };
  return { effectiveOn, prices };
}

// ERB: the national diesel price ("DIESEL 34.45 38.18 3.73" under CURRENT
// NEW, or "DIESEL (LSG) 25.11" alone), from midnight on the day the
// statement names -- the next morning -- else from the 1st of the month in
// its title.
export function parseErb(text: string): ParseResult {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const flat = lines.join(" ");

  const dieselLine = lines.find((l) => /^DIESEL\b/i.test(l) && /\d/.test(l));
  if (!dieselLine) return { error: "couldn't find the diesel price" };
  const figures = (dieselLine.replace(/^DIESEL(\s*\([^)]*\))?/i, "").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (!figures.length) return { error: "couldn't read the diesel price" };
  const hasCurrentNew = /CURRENT\s+NEW/i.test(flat);
  const diesel = hasCurrentNew && figures.length >= 2 ? figures[1] : figures[0];
  const [lo, hi] = DIESEL_RANGE.ZMW;
  if (!(diesel >= lo && diesel <= hi)) return { error: `the diesel price read, ${diesel}, is out of range` };

  const midnight = flat.match(new RegExp(`effect at midnight on (\\d{1,2})\\s*(?:st|nd|rd|th)?\\s+(${MONTH_RE})\\s*,?\\s*(\\d{4})`, "i"));
  const title = flat.match(new RegExp(`PRICES FOR (${MONTH_RE})\\s+(\\d{4})`, "i"));
  const effectiveOn = midnight
    ? nextDay(Number(midnight[3]), monthNo(midnight[2]), Number(midnight[1]))
    : title ? iso(Number(title[2]), monthNo(title[1]), 1) : null;
  if (!effectiveOn) return { error: "couldn't find the date the prices apply from" };
  return { effectiveOn, prices: [{ place: "National", diesel }] };
}

// The newest notice among links like ".../Cap Prices for the Month of
// December 2026.pdf" or ".../december-2026-petroleum-pump-prices-...":
// the one naming the latest month and year.
export function newestByMonth<T extends { text: string }>(items: T[]): (T & { year: number; month: number }) | null {
  let best: (T & { year: number; month: number }) | null = null;
  for (const it of items) {
    const t = safeDecode(it.text).toLowerCase();
    const m = t.match(new RegExp(`(${MONTH_RE})[^0-9a-z]{0,3}(?:[a-z ]{0,12})?(\\d{4})`));
    if (!m) continue;
    const year = Number(m[2]);
    const month = monthNo(m[1]);
    if (!best || year > best.year || (year === best.year && month > best.month)) best = { ...it, year, month };
  }
  return best;
}
