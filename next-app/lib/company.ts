// The signed-in company's letterhead: printed at the top of invoices, truck
// reports, trip ledgers, cashbook statements and estimates, and its bank
// details under "Remit to" on invoices. Its branding -- logo, colour and a
// footer line -- dresses every printout. Kept per organization
// (organizations.legal_name ... document_footer, edited in Admin ->
// Company); app/(app)/layout.tsx reads it once and hands it down with
// <CompanyProvider> (lib/components/Company.tsx).

export type CompanyDetails = {
  name: string; // legal_name, or the organization's name when that's empty
  registration_no: string | null;
  tax_id: string | null;
  address: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  bank_details: string | null;
  // a PNG, JPEG or WebP data URL, already scaled down in the browser
  logo: string | null;
  // "#RRGGBB"; documents use DEFAULT_BRAND_COLOR when it's empty
  brand_color: string | null;
  // one line at the foot of every printed page
  document_footer: string | null;
};

// The organizations columns behind it: the letterhead's text fields, then
// the branding (checked separately -- see BRAND_LIMITS).
export const COMPANY_FIELDS = ["legal_name", "registration_no", "tax_id", "address", "contact_phone", "contact_email", "bank_details", "document_footer"] as const;
export type CompanyField = (typeof COMPANY_FIELDS)[number];
export const BRAND_FIELDS = ["logo", "brand_color"] as const;

// The most each field may hold; the API refuses anything longer.
export const COMPANY_MAX: Record<CompanyField, number> = {
  legal_name: 120,
  registration_no: 120,
  tax_id: 120,
  address: 300,
  contact_phone: 60,
  contact_email: 120,
  bank_details: 600,
  document_footer: 160,
};

// A logo is stored as a data URL (so it prints the instant the page does,
// with nothing to fetch): PNG, JPEG or WebP, scaled down before upload.
export const LOGO_MAX_CHARS = 250_000;
export const LOGO_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

// The navy the app itself uses: what documents wear until a company picks
// its own colour.
export const DEFAULT_BRAND_COLOR = "#1E3A5F";

// Suggestions in Admin -> Company; any other colour can be typed in.
export const BRAND_SWATCHES = [
  { name: "Navy", hex: "#1E3A5F" },
  { name: "Royal blue", hex: "#1D4ED8" },
  { name: "Teal", hex: "#0F766E" },
  { name: "Forest green", hex: "#166534" },
  { name: "Maroon", hex: "#8B1E2D" },
  { name: "Burnt orange", hex: "#B45309" },
  { name: "Plum", hex: "#5B2A86" },
  { name: "Charcoal", hex: "#2F3640" },
] as const;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c: number[]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("").toUpperCase();
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);
function luminance(c: number[]) {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// The shades a document is printed in, from the company's colour:
// accent for rules and the amount-due band, ink for text in that colour on
// white (darkened until it reads at 4.5:1, so a pale brand colour still
// prints legibly), on for text on an accent fill, soft for tinted headers.
export function docPalette(brand: string | null | undefined) {
  const hex = brand && HEX_COLOR.test(brand) ? brand.toUpperCase() : DEFAULT_BRAND_COLOR;
  const base = rgb(hex);
  const white = [255, 255, 255];
  const black = [20, 30, 25];
  let ink = base;
  for (let t = 0.1; contrast(ink, white) < 4.5 && t <= 1; t += 0.1) ink = mix(base, black, t);
  return {
    accent: hex,
    ink: toHex(ink),
    on: contrast(base, white) >= contrast(base, black) ? "#FFFFFF" : "#141E19",
    soft: toHex(mix(base, white, 0.9)),
    rule: toHex(mix(base, white, 0.75)),
  };
}

// The footer printed at the bottom of every page: the company's own line,
// else its name with its registration and tax numbers.
export function footerLine(c: CompanyDetails): string {
  const own = c.document_footer?.trim();
  if (own) return own;
  return [c.name, ...splitLines(c.registration_no), ...splitLines(c.tax_id)].filter(Boolean).join(" · ");
}

export const splitLines = (s: string | null | undefined) =>
  (s ?? "").split("\n").map((l) => l.trim()).filter(Boolean);

// The small print under the name, top to bottom; empty fields are left out.
export function letterheadLines(c: CompanyDetails): string[] {
  return [
    ...splitLines(c.registration_no),
    ...splitLines(c.tax_id),
    ...splitLines(c.address),
    [c.contact_phone, c.contact_email].map((s) => s?.trim()).filter(Boolean).join(" · "),
  ].filter(Boolean);
}
