import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extractText, getDocumentProxy } from "unpdf";
import { z } from "zod";
import { DIESEL_RANGE, newestByMonth, parseErb, parseEwura, type ParsedNotice, type ParseResult } from "@/lib/fuel/parse";

// Fetches the official diesel prices behind the route estimates: EWURA's
// monthly cap prices for Tanzania (a price per town) and ERB's pump price
// statement for Zambia (one national price). For each regulator it finds
// the newest notice on its website, reads the diesel price out of the PDF
// -- with the app's own reader (lib/fuel/parse.ts), or, when that fails on
// a scan or a new layout, with Claude -- checks it, and saves it in
// fuel_prices with org_id null, shared by every company. Every look is
// logged in fuel_price_checks, which the Estimator shows.
//
// Nothing is saved unless it passes the checks: every price in a plausible
// range, the main town there (and at least 30 towns for EWURA), a date
// that makes sense, and no town more than 25% away from its last official
// price. A notice that fails is logged as refused, for someone to enter by
// hand if it's right.

export type OfficialSource = "ewura" | "erb";
export type CheckOutcome = "new" | "unchanged" | "failed" | "refused";
export type CheckResult = {
  source: OfficialSource;
  outcome: CheckOutcome;
  noticeUrl: string | null;
  noticeTitle: string | null;
  effectiveOn: string | null;
  places: number | null;
  readBy: "parser" | "claude" | null;
  detail: string | null;
};

type Notice = { url: string; title: string };

type SourceDef = {
  source: OfficialSource;
  name: string;
  country: "TZ" | "ZM";
  currency: "TZS" | "ZMW";
  host: string;
  // the town whose price stands for the country when nothing says where
  // fuel is bought
  reference: string;
  find: () => Promise<Notice>;
  parse: (text: string) => ParseResult;
  // what Claude is told the document is, when the app's reader fails
  claudeBrief: string;
};

const MAX_JUMP = 0.25;
const MIN_EWURA_TOWNS = 30;
const PDF_MAX_BYTES = 15 * 1024 * 1024;
const PAGE_MAX_BYTES = 3 * 1024 * 1024;
const RECHECK_MINUTES = 10;
const KEEP_CHECKS_DAYS = 180;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// A plain browser's, so the sites serve their usual pages.
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

class CheckError extends Error {}

const onHost = (u: URL, host: string) => u.protocol === "https:" && (u.hostname === host || u.hostname.endsWith("." + host));

// A page or file from the regulator's own site, never anywhere else.
async function fetchFrom(host: string, url: string, maxBytes: number): Promise<{ bytes: Uint8Array; url: string }> {
  const u = new URL(url);
  if (!onHost(u, host)) throw new CheckError(`a link led off ${host}`);
  let res: Response;
  try {
    res = await fetch(u, { headers: { "user-agent": USER_AGENT, accept: "*/*" }, redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new CheckError(`${host} didn't answer`);
  }
  if (!onHost(new URL(res.url || u.href), host)) throw new CheckError(`${host} sent the request elsewhere`);
  if (!res.ok) throw new CheckError(`${host} answered ${res.status}`);
  const declared = Number(res.headers.get("content-length"));
  if (declared > maxBytes) throw new CheckError(`the file on ${host} is too large`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new CheckError(`the file on ${host} is too large`);
  return { bytes, url: res.url || u.href };
}

const pageLinks = (html: string, base: string) => {
  const out: string[] = [];
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    try {
      out.push(new URL(m[1].replace(/&amp;/g, "&"), base).href);
    } catch {
      // not a link
    }
  }
  return [...new Set(out)];
};

const fileTitle = (url: string) => {
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  return name.replace(/\.pdf$/i, "").replace(/^[a-z]{2}[-_]\d{6,}[-_]/i, "").replace(/\s+/g, " ").trim().slice(0, 200);
};

const EWURA: SourceDef = {
  source: "ewura",
  name: "EWURA",
  country: "TZ",
  currency: "TZS",
  host: "ewura.go.tz",
  reference: "Dar es Salaam",
  // the price list page links each month's cap prices notice as a PDF
  async find() {
    const listing = "https://www.ewura.go.tz/publications/petroleum-price";
    const page = await fetchFrom(this.host, listing, PAGE_MAX_BYTES);
    const pdfs = pageLinks(new TextDecoder().decode(page.bytes), page.url).filter((l) => {
      const name = decodeURIComponent(l).toLowerCase();
      return name.endsWith(".pdf") && name.includes("cap") && !/\/sw[-_]/.test(name) && !name.includes("lpg");
    });
    if (!pdfs.length) throw new CheckError("no cap prices notice is listed on EWURA's price page");
    const newest = newestByMonth(pdfs.map((url) => ({ text: url, url }))) ?? { url: pdfs[0] };
    return { url: newest.url, title: fileTitle(newest.url) };
  },
  parse: parseEwura,
  claudeBrief:
    "This should be EWURA's notice of the cap prices for petroleum products in Tanzania for one month: a table of towns with a price per litre in TZS for petrol, diesel and kerosene. Read the diesel price for every town in the table, with the town's name as written, and the date the prices apply from.",
};

const ERB: SourceDef = {
  source: "erb",
  name: "ERB",
  country: "ZM",
  currency: "ZMW",
  host: "erb.org.zm",
  reference: "National",
  // the newsroom links each month's pump price statement page, which links
  // the statement itself as a PDF
  async find() {
    const news = await fetchFrom(this.host, "https://www.erb.org.zm/newsroom/", PAGE_MAX_BYTES);
    const pages = pageLinks(new TextDecoder().decode(news.bytes), news.url).filter((l) => /petroleum-pump-prices/i.test(l) && !/wholesale/i.test(l));
    const newest = newestByMonth(pages.map((url) => ({ text: new URL(url).pathname.replace(/[-/]+/g, " "), url })));
    if (!newest) throw new CheckError("no pump price statement is listed in ERB's newsroom");
    const page = await fetchFrom(this.host, newest.url, PAGE_MAX_BYTES);
    const pdfs = pageLinks(new TextDecoder().decode(page.bytes), page.url).filter((l) => /\.pdf$/i.test(new URL(l).pathname));
    const pdf =
      pdfs.find((l) => /CurrentFuelPumpPrices/i.test(l)) ??
      pdfs.find((l) => /pump[-_ ]?prices/i.test(decodeURIComponent(l)) && !/wholesale|build/i.test(decodeURIComponent(l)));
    if (!pdf) throw new CheckError(`the ${newest.month ? new Date(Date.UTC(newest.year, newest.month - 1, 1)).toLocaleString("en-GB", { month: "long", timeZone: "UTC" }) + " " : ""}pump price statement page has no statement PDF`);
    const slug = new URL(newest.url).pathname.split("/").filter(Boolean).pop() ?? "";
    const title = slug.replace(/-and-price-build-ups?$/i, "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    return { url: pdf, title: title.slice(0, 200) || fileTitle(pdf) };
  },
  parse: parseErb,
  claudeBrief:
    "This should be ERB's statement of fuel pump prices in Zambia for one month. Read the national pump price per litre in ZMW for diesel (low sulphur gas oil) -- the new price where both the current and the new are given -- and the date it applies from (the day after the midnight it takes effect on, else the 1st of the month the statement is for). Give it as a single price with the place \"National\".",
};

export const OFFICIAL_SOURCES: SourceDef[] = [EWURA, ERB];

async function pdfText(bytes: Uint8Array): Promise<string | null> {
  try {
    const pdf = await getDocumentProxy(bytes.slice());
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  } catch {
    return null;
  }
}

const ClaudeReading = z.object({
  is_price_notice: z.boolean().describe("false if this isn't the price notice described, or its prices can't be read"),
  effective_on: z.string().describe("the date the prices apply from, as YYYY-MM-DD"),
  prices: z.array(z.object({ place: z.string(), diesel_per_litre: z.number() })),
});

// When the app's reader can't read a notice: Claude reads the PDF itself,
// and what it reads goes through the same checks.
async function readWithClaude(def: SourceDef, bytes: Uint8Array): Promise<ParseResult> {
  if (!process.env.ANTHROPIC_API_KEY) return { error: "the app's reader couldn't read it, and Claude isn't set up on this server" };
  const client = new Anthropic();
  try {
    const res = await client.beta.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "high", format: betaZodOutputFormat(ClaudeReading) },
      messages: [
        {
          role: "user",
          content: [
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(bytes).toString("base64") } },
            {
              type: "text",
              text: `${def.claudeBrief} Copy the figures exactly as printed; don't estimate or fill in a price that isn't there. If the document isn't this notice, or the diesel prices can't be read, set is_price_notice to false.`,
            },
          ],
        },
      ],
    });
    if (res.stop_reason === "refusal") return { error: "Claude declined to read it" };
    if (res.stop_reason === "max_tokens") return { error: "Claude's reading was cut short" };
    const out = res.parsed_output;
    if (!out) return { error: "Claude's reading couldn't be used" };
    if (!out.is_price_notice) return { error: "Claude couldn't find the diesel prices in it" };
    return { effectiveOn: out.effective_on.trim(), prices: out.prices.map((p) => ({ place: p.place.replace(/\s+/g, " ").trim().slice(0, 80), diesel: p.diesel_per_litre })) };
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return { error: "Claude was busy; it'll be tried again tomorrow" };
    if (e instanceof Anthropic.APIConnectionError) return { error: "Claude couldn't be reached; it'll be tried again tomorrow" };
    if (e instanceof Anthropic.APIError) return { error: `Claude answered ${e.status ?? "with an error"}` };
    throw e;
  }
}

const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const fmt = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });

// Why a notice's prices can't be saved, or null if they can.
export function vetNotice(
  def: Pick<SourceDef, "source" | "currency" | "reference">,
  notice: ParsedNotice,
  previous: Map<string, number>,
  today: string,
): { error: string } | { prices: ParsedNotice["prices"] } {
  if (!DATE.test(notice.effectiveOn) || Number.isNaN(Date.parse(notice.effectiveOn + "T00:00:00Z"))) return { error: "the date it applies from couldn't be read" };
  if (notice.effectiveOn > addDays(today, 45)) return { error: `it says it applies from ${notice.effectiveOn}, too far ahead` };
  if (notice.effectiveOn < addDays(today, -400)) return { error: `it says it applies from ${notice.effectiveOn}, over a year ago` };

  // one price per town
  const seen = new Set<string>();
  const prices = notice.prices.filter((p) => {
    const k = p.place.toLowerCase();
    if (!p.place || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (def.source === "ewura") {
    if (prices.length < MIN_EWURA_TOWNS) return { error: `only ${prices.length} towns were read` };
    if (!prices.some((p) => p.place.toLowerCase() === def.reference.toLowerCase())) return { error: `${def.reference} wasn't among the towns read` };
  } else if (prices.length !== 1) {
    return { error: `${prices.length} prices were read where one national price was expected` };
  }
  const named = def.source === "erb" ? prices.map((p) => ({ ...p, place: def.reference })) : prices;

  const [lo, hi] = DIESEL_RANGE[def.currency];
  const odd = named.find((p) => !(Number.isFinite(p.diesel) && p.diesel >= lo && p.diesel <= hi));
  if (odd) return { error: `${odd.place}'s diesel price was read as ${fmt(odd.diesel)} ${def.currency}, which can't be right` };

  for (const p of named) {
    const before = previous.get(p.place.toLowerCase());
    if (before && Math.abs(p.diesel / before - 1) > MAX_JUMP) {
      return { error: `${p.place}'s diesel price was read as ${fmt(p.diesel)} ${def.currency}, over 25% away from ${fmt(before)} last time` };
    }
  }
  return { prices: named };
}

// Look for a new notice from one regulator, and save its prices if they pass.
async function checkSource(admin: SupabaseClient, def: SourceDef, today: string): Promise<CheckResult> {
  const result: CheckResult = { source: def.source, outcome: "failed", noticeUrl: null, noticeTitle: null, effectiveOn: null, places: null, readBy: null, detail: null };
  try {
    const notice = await def.find();
    result.noticeUrl = notice.url.slice(0, 500);
    result.noticeTitle = notice.title || null;

    // the same notice as last time, already saved: nothing to do
    const { data: before } = await admin
      .from("fuel_price_checks")
      .select("outcome, read_by, effective_on, places")
      .eq("source", def.source)
      .eq("notice_url", result.noticeUrl)
      .order("checked_at", { ascending: false })
      .limit(5);
    const done = (before ?? []).find((c) => c.outcome === "new" || c.outcome === "unchanged");
    if (done) {
      return { ...result, outcome: "unchanged", effectiveOn: done.effective_on, places: done.places, detail: "the newest notice is already in" };
    }

    const pdf = await fetchFrom(def.host, notice.url, PDF_MAX_BYTES);
    if (new TextDecoder().decode(pdf.bytes.slice(0, 5)) !== "%PDF-") throw new CheckError("the notice isn't a PDF");

    const text = await pdfText(pdf.bytes);
    let parsed: ParseResult = text ? def.parse(text) : { error: "its text couldn't be extracted" };
    result.readBy = "parser";
    if ("error" in parsed) {
      // Claude reads it, once per notice: a reading that failed the checks
      // won't come out differently tomorrow
      if ((before ?? []).some((c) => c.read_by === "claude")) {
        return { ...result, outcome: "refused", readBy: null, detail: `couldn't be read (${parsed.error}), and Claude's reading failed the checks before; enter the price by hand` };
      }
      const readerError = parsed.error;
      parsed = await readWithClaude(def, pdf.bytes);
      if ("error" in parsed) return { ...result, readBy: null, detail: `couldn't be read: ${readerError}; ${parsed.error}` };
      result.readBy = "claude";
    }
    result.effectiveOn = DATE.test(parsed.effectiveOn) ? parsed.effectiveOn : null;
    result.places = parsed.prices.length;

    // already saved (by an earlier check of another link to it)
    const { count } = await admin
      .from("fuel_prices")
      .select("id", { count: "exact", head: true })
      .is("org_id", null)
      .eq("source", def.source)
      .eq("effective_on", parsed.effectiveOn);
    if (count) return { ...result, outcome: "unchanged", detail: "these prices are already in" };

    // the last official prices before these, to catch a misreading
    const { data: lastDay } = await admin
      .from("fuel_prices")
      .select("effective_on")
      .is("org_id", null)
      .eq("source", def.source)
      .lt("effective_on", parsed.effectiveOn)
      .order("effective_on", { ascending: false })
      .limit(1)
      .maybeSingle();
    const previous = new Map<string, number>();
    if (lastDay) {
      const { data: last } = await admin
        .from("fuel_prices")
        .select("place, price")
        .is("org_id", null)
        .eq("source", def.source)
        .eq("effective_on", lastDay.effective_on)
        .limit(1000);
      for (const p of last ?? []) previous.set(String(p.place ?? def.reference).toLowerCase(), Number(p.price));
    }

    const vetted = vetNotice(def, parsed, previous, today);
    if ("error" in vetted) return { ...result, outcome: "refused", detail: vetted.error };

    const monthName = new Date(parsed.effectiveOn + "T00:00:00Z").toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    const note = `${def.name} ${def.source === "ewura" ? "cap" : "pump price"}, ${monthName}${result.readBy === "claude" ? " (read by Claude)" : ""}`;
    const { error } = await admin.from("fuel_prices").insert(
      vetted.prices.map((p) => ({
        org_id: null,
        country: def.country,
        place: p.place,
        price: p.diesel,
        currency: def.currency,
        effective_on: parsed.effectiveOn,
        source: def.source,
        note,
      })),
    );
    if (error) {
      if (error.code === "23505") return { ...result, outcome: "unchanged", detail: "these prices are already in" };
      return { ...result, detail: `couldn't be saved: ${error.message}` };
    }
    return { ...result, outcome: "new", places: vetted.prices.length, detail: null };
  } catch (e) {
    if (e instanceof CheckError) return { ...result, detail: e.message };
    return { ...result, detail: `something went wrong: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500) };
  }
}

// Check every regulator and log what came of it. With `unlessRecent`, a
// regulator checked in the last few minutes is left alone (someone pressing
// "Check now" twice).
export async function checkOfficialPrices(admin: SupabaseClient, today: string, opts: { unlessRecent?: boolean } = {}): Promise<CheckResult[]> {
  const since = new Date(Date.now() - RECHECK_MINUTES * 60_000).toISOString();
  const results = await Promise.all(
    OFFICIAL_SOURCES.map(async (def) => {
      if (opts.unlessRecent) {
        const { data: recent } = await admin.from("fuel_price_checks").select("id").eq("source", def.source).gte("checked_at", since).limit(1);
        if (recent?.length) return null;
      }
      const r = await checkSource(admin, def, today);
      await admin.from("fuel_price_checks").insert({
        source: r.source,
        outcome: r.outcome,
        notice_url: r.noticeUrl,
        notice_title: r.noticeTitle,
        effective_on: r.effectiveOn,
        places: r.places,
        read_by: r.readBy,
        detail: r.detail?.slice(0, 500) ?? null,
      });
      return r;
    }),
  );
  await admin.from("fuel_price_checks").delete().lt("checked_at", new Date(Date.now() - KEEP_CHECKS_DAYS * 86_400_000).toISOString());
  return results.filter((r): r is CheckResult => r !== null);
}

export type OfficialStatus = {
  source: OfficialSource;
  name: string;
  country: string;
  currency: string;
  reference: string;
  // the newest prices saved, and the ones before, at the reference town
  latest: { effectiveOn: string; places: number; referencePrice: number | null; note: string | null } | null;
  previous: { effectiveOn: string; referencePrice: number | null } | null;
  lastCheck: { checkedAt: string; outcome: CheckOutcome; noticeTitle: string | null; noticeUrl: string | null; effectiveOn: string | null; readBy: string | null; detail: string | null } | null;
};

// What the Estimator shows about the official prices: each regulator's
// newest notice saved, and how the last look for a new one went.
export async function officialStatus(admin: SupabaseClient): Promise<OfficialStatus[]> {
  return Promise.all(
    OFFICIAL_SOURCES.map(async (def) => {
      const base = () => admin.from("fuel_prices").select("effective_on, place, price, note").is("org_id", null).eq("source", def.source);
      const [newest, check] = await Promise.all([
        base().order("effective_on", { ascending: false }).limit(1).maybeSingle(),
        admin.from("fuel_price_checks").select("checked_at, outcome, notice_title, notice_url, effective_on, read_by, detail").eq("source", def.source).order("checked_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      const status: OfficialStatus = { source: def.source, name: def.name, country: def.country, currency: def.currency, reference: def.reference, latest: null, previous: null, lastCheck: null };
      const c = check.data;
      if (c) status.lastCheck = { checkedAt: c.checked_at, outcome: c.outcome, noticeTitle: c.notice_title, noticeUrl: c.notice_url, effectiveOn: c.effective_on, readBy: c.read_by, detail: c.detail };
      if (!newest.data) return status;
      const on = newest.data.effective_on as string;
      const refOf = (rows: { place: string | null; price: number }[] | null) => {
        const r = (rows ?? []).find((p) => (p.place ?? def.reference).toLowerCase() === def.reference.toLowerCase());
        return r ? Number(r.price) : null;
      };
      const [count, ref, prevDay] = await Promise.all([
        admin.from("fuel_prices").select("id", { count: "exact", head: true }).is("org_id", null).eq("source", def.source).eq("effective_on", on),
        base().eq("effective_on", on).ilike("place", def.reference).limit(1),
        base().lt("effective_on", on).order("effective_on", { ascending: false }).limit(1).maybeSingle(),
      ]);
      status.latest = { effectiveOn: on, places: count.count ?? 0, referencePrice: refOf(ref.data), note: newest.data.note };
      if (prevDay.data) {
        const prevOn = prevDay.data.effective_on as string;
        const { data: prevRef } = await base().eq("effective_on", prevOn).ilike("place", def.reference).limit(1);
        status.previous = { effectiveOn: prevOn, referencePrice: refOf(prevRef) };
      }
      return status;
    }),
  );
}
