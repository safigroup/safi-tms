"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { LoadingRows, PageLoading } from "@/lib/components/Loading";
import { PageBand } from "@/lib/components/PageBand";
import { m0 } from "@/lib/format";

// Safi TMS -> Quote requests: what came in from the company's public quote
// page (safitms.com/q/<slug>, app/q), and -- for owners, admins and
// finance -- what that page shows (GET /api/quotes, PUT /api/quotes/settings).

type QuoteRequest = {
  id: string;
  ref: string;
  route_id: string | null;
  route_label: string;
  price_shown_usd: number | null;
  cargo: string;
  packing: "container_40" | "container_20" | "loose";
  weight_t: number | null;
  ready_on: string | null;
  name: string;
  company: string | null;
  phone: string;
  email: string | null;
  message: string | null;
  lang: "en" | "fr";
  source: string | null;
  status: "new" | "quoted" | "won" | "lost";
  created_at: string;
};

type RouteSetting = {
  routeId: string;
  name: string;
  label: string;
  borders: string[];
  slug: string;
  shown: boolean;
  priceFromUsd: number | null;
  validUntil: string | null;
  billed: { trips: number; delivered: number; low: number | null; high: number | null };
  // the Estimator's latest for the route: trip costs, and with its share of owning costs
  estimate: { computedOn: string; confidence: string; tripUsd: number; fullUsd: number | null } | null;
};

type Visits = { days: number; total: number; company: number; byRoute: Record<string, number> };
type Payload = { page: { slug: string; live: boolean }; canPublish: boolean; requests: QuoteRequest[]; routes: RouteSetting[] | null; visits: Visits };

const PACKING: Record<QuoteRequest["packing"], string> = { container_40: "40ft container", container_20: "20ft container", loose: "Loose or bagged" };
const STATUS: Record<QuoteRequest["status"], [string, string]> = {
  new: ["New", "warn"],
  quoted: ["Quoted", "violet"],
  won: ["Won", "good"],
  lost: ["Lost", "grey"],
};
// Trips need this many deliveries before the page shows their times.
const MIN_TRIPS = 5;

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const digits = (phone: string) => phone.replace(/\D/g, "");

export default function QuotesPage() {
  const boot = useBootstrap();
  const { data } = boot;
  const loadError = bootstrapProblem(boot);
  const [got, setGot] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"requests" | "routes">("requests");
  const [filter, setFilter] = useState<QuoteRequest["status"] | "all">("all");
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/quotes");
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(body.error || "Couldn't load quote requests — try refreshing.");
      return;
    }
    setError(null);
    setGot(body);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- standard fetch-on-mount
    load();
  }, [load]);

  if (!data) return <PageLoading kicker="Quote requests" figs={4} body="split" />;

  const requests = got?.requests ?? [];
  const count = (s: QuoteRequest["status"]) => requests.filter((r) => r.status === s).length;
  const shown = filter === "all" ? requests : requests.filter((r) => r.status === filter);
  const current = requests.find((r) => r.id === selected) ?? null;
  const newCount = count("new");

  async function setStatus(r: QuoteRequest, status: QuoteRequest["status"]) {
    const res = await fetch(`/api/quotes/requests/${r.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      toast.error(body.error || "Couldn't save that");
      return;
    }
    toast.success(`${r.ref} marked ${STATUS[status][0].toLowerCase()}`);
    await load();
    await boot.refresh();
  }

  return (
    <>
      {loadError ? <div className="note bad">{loadError}</div> : null}
      <PageBand
        kicker="Quote requests"
        title={!got ? "Quote requests" : newCount ? `${newCount} new ${newCount === 1 ? "request" : "requests"} to price` : "No new requests"}
        sub={got ? <>From <a href={`/q/${got.page.slug}`} target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>safitms.com/q/{got.page.slug}</a> · {got.page.live ? "page is live" : "page is switched off"}</> : undefined}
        tabs={got?.canPublish ? [{ key: "requests", label: "Requests", count: requests.length }, { key: "routes", label: "Published routes" }] : undefined}
        tab={tab}
        onTab={(k) => setTab(k as "requests" | "routes")}
        figs={got && tab === "requests" ? [
          { key: "new", k: "New", v: count("new"), tone: count("new") ? "warn" : undefined, on: filter === "new", onClick: () => setFilter(filter === "new" ? "all" : "new") },
          { key: "quoted", k: "Quoted", v: count("quoted"), on: filter === "quoted", onClick: () => setFilter(filter === "quoted" ? "all" : "quoted") },
          { key: "won", k: "Won", v: count("won"), tone: count("won") ? "pos" : undefined, on: filter === "won", onClick: () => setFilter(filter === "won" ? "all" : "won") },
          { key: "lost", k: "Lost", v: count("lost"), on: filter === "lost", onClick: () => setFilter(filter === "lost" ? "all" : "lost") },
          { key: "visits", k: `Page visits, ${got.visits.days} days`, v: got.visits.total, n: "people, once a page a day" },
        ] : undefined}
      />
      {error ? <div className="note bad">{error}</div> : null}

      {tab === "routes" && got?.canPublish && got.routes ? (
        <PublishPanel key={JSON.stringify(got.routes) + got.page.live} page={got.page} routes={got.routes} visits={got.visits} onSaved={load} />
      ) : (
        <div className="grid">
          <section className="panel">
            <div className="panel-head">
              <h2>{filter === "all" ? "Requests" : `${STATUS[filter][0]} requests`}</h2>
              <span className="r-min">newest first</span>
            </div>
            {!got && !error ? <LoadingRows rows={5} /> : (
              <ul className="list">
                {shown.length ? shown.map((r) => (
                  <li
                    key={r.id}
                    className={"tap" + (r.id === selected ? " sel" : "")}
                    role="button"
                    tabIndex={0}
                    aria-pressed={r.id === selected}
                    onClick={() => setSelected(r.id)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelected(r.id); } }}
                  >
                    <div>
                      <div className="r-no">{r.ref} · {when(r.created_at)}</div>
                      <div className="r-title">{r.company || r.name}</div>
                      <div className="r-sub">{r.route_label} · {r.cargo}{r.weight_t ? ` · ${r.weight_t} t` : ""}</div>
                    </div>
                    <div className="r-right"><span className={"pill " + STATUS[r.status][1]}>{STATUS[r.status][0]}</span></div>
                  </li>
                )) : (
                  <li className="empty">{requests.length ? "None with this status." : got?.page.live ? "No requests yet. Share your quote page's link to bring some in." : "No requests yet. Switch the page on under Published routes."}</li>
                )}
              </ul>
            )}
          </section>
          <section className="panel">
            <div className="panel-head"><h2>{current ? `${current.ref} · ${current.company || current.name}` : "Request"}</h2></div>
            <div className="panel-body">
              {current ? <RequestDetail r={current} onStatus={(s) => setStatus(current, s)} /> : <div className="empty">Pick a request.</div>}
            </div>
          </section>
        </div>
      )}
    </>
  );
}

function RequestDetail({ r, onStatus }: { r: QuoteRequest; onStatus: (s: QuoteRequest["status"]) => void }) {
  const rows: [string, string | null][] = [
    ["Route", r.route_label],
    ["Price shown", r.price_shown_usd !== null ? `From ${m0(r.price_shown_usd)}` : "On request"],
    ["Cargo", r.cargo],
    ["Packed as", PACKING[r.packing]],
    ["Weight", r.weight_t !== null ? `${r.weight_t} t` : null],
    ["Ready to load", r.ready_on],
    ["Name", r.name],
    ["Company", r.company],
    ["Phone / WhatsApp", r.phone],
    ["Email", r.email],
    ["Came from", [r.source, r.lang === "fr" ? "page in French" : "page in English"].filter(Boolean).join(" · ")],
    ["Received", when(r.created_at)],
  ];
  const estimate = `/estimates?${new URLSearchParams({ ...(r.route_id ? { route: r.route_id } : {}), ...(r.weight_t ? { tonnage: String(r.weight_t) } : {}) }).toString()}`;
  const hello = r.lang === "fr"
    ? `Bonjour ${r.name}, merci pour votre demande ${r.ref} (${r.route_label}).`
    : `Hello ${r.name}, thank you for your quote request ${r.ref} (${r.route_label}).`;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <dl className="quote-facts">
        {rows.filter((x): x is [string, string] => !!x[1]).map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      {r.message ? <div className="note" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{r.message}</div> : null}
      <Link href={estimate} className="quote-primary">Make an estimate</Link>
      <div className="d-hint" style={{ marginTop: -6 }}>Opens the Estimator with this route{r.weight_t ? " and weight" : ""} filled in.</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <a className="act" href={`https://wa.me/${digits(r.phone)}?text=${encodeURIComponent(hello)}`} target="_blank" rel="noopener noreferrer">Reply on WhatsApp</a>
        <a className="act" href={`tel:${r.phone.replace(/[^\d+]/g, "")}`}>Call</a>
        {r.email ? <a className="act" href={`mailto:${r.email}?subject=${encodeURIComponent(`${r.ref} · ${r.route_label}`)}`}>Email</a> : null}
      </div>
      <div>
        <div className="d-hint" style={{ marginBottom: 6 }}>Status</div>
        <div className="chips" role="group" aria-label="Status">
          {(Object.keys(STATUS) as QuoteRequest["status"][]).map((s) => (
            <button key={s} type="button" className={"chip" + (r.status === s ? " on" : "")} aria-pressed={r.status === s} onClick={() => r.status !== s && onStatus(s)}>
              {STATUS[s][0]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

type Draft = { shown: boolean; price: string; validUntil: string };

function PublishPanel({ page, routes, visits, onSaved }: { page: Payload["page"]; routes: RouteSetting[]; visits: Visits; onSaved: () => Promise<void> }) {
  const [live, setLive] = useState(page.live);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(routes.map((r) => [r.routeId, { shown: r.shown, price: r.priceFromUsd !== null ? String(r.priceFromUsd) : "", validUntil: r.validUntil ?? "" }])),
  );
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const set = (id: string, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));
  const link = `${typeof window === "undefined" ? "https://safitms.com" : window.location.origin}/q/${page.slug}`;
  const shownCount = routes.filter((r) => drafts[r.routeId].shown).length;

  async function save() {
    setSaving(true);
    setNote(null);
    const res = await fetch("/api/quotes/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        live,
        routes: routes.map((r) => ({ routeId: r.routeId, shown: drafts[r.routeId].shown, priceFromUsd: drafts[r.routeId].price.trim() || null, validUntil: drafts[r.routeId].validUntil || null })),
      }),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return setNote(body.error || "Couldn't save");
    toast.success("Quote page saved");
    await onSaved();
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <section className="panel">
        <div className="panel-body" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "12px 24px" }}>
          <div style={{ minWidth: 0 }}>
            <div className="r-title">Your quote page</div>
            <div className="r-mono" style={{ fontSize: 13, overflowWrap: "anywhere" }}><a href={`/q/${page.slug}`} target="_blank" rel="noopener noreferrer">{link.replace(/^https?:\/\//, "")}</a></div>
            <div className="r-sub">English and French · name and contact details from Admin → Company · requests emailed to owners and admins</div>
            <div className="r-sub">{visits.company} {visits.company === 1 ? "visit" : "visits"} to this page and {visits.total - visits.company} to its routes in the last {visits.days} days</div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
              <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Page is live
            </label>
            <button type="button" className="act" onClick={() => navigator.clipboard.writeText(link).then(() => toast.success("Link copied"), () => toast.error("Couldn't copy — select the link instead"))}>Copy link</button>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Routes and the price shown</h2>
          <span className="r-min">{shownCount} of {routes.length} on the page · per truck, USD</span>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table className="quote-routes">
            <thead>
              <tr>
                <th scope="col">Route</th>
                <th scope="col">On the page</th>
                <th scope="col">From price</th>
                <th scope="col">Valid until</th>
                <th scope="col">Billed on your trips, last 12 months</th>
                <th scope="col">Estimated cost a trip</th>
                <th scope="col">Visits, {visits.days} days</th>
              </tr>
            </thead>
            <tbody>
              {routes.map((r) => {
                const d = drafts[r.routeId];
                const price = Number(d.price);
                const est = r.estimate;
                // a "from" price that doesn't cover what a trip costs
                const short = d.price.trim() && price > 0 && est
                  ? price < est.tripUsd ? "below the trip costs" : est.fullUsd !== null && price < est.fullUsd ? "covers trip costs, not the full cost" : null
                  : null;
                return (
                  <tr key={r.routeId}>
                    <th scope="row">
                      <div>{r.label}</div>
                      <div className="r-mono">{r.borders.length ? `via ${r.borders.join(", ")}` : r.name}</div>
                    </th>
                    <td><input type="checkbox" checked={d.shown} onChange={(e) => set(r.routeId, { shown: e.target.checked })} aria-label={`Show ${r.label}`} /></td>
                    <td>
                      <input type="number" min="0" step="1" inputMode="decimal" placeholder="On request" value={d.price} onChange={(e) => set(r.routeId, { price: e.target.value })} aria-label={`From price for ${r.label}`} />
                      {short ? <div className={"quote-price-warn" + (price < (est?.tripUsd ?? 0) ? " bad" : "")}>{short}</div> : null}
                    </td>
                    <td><input type="date" value={d.validUntil} onChange={(e) => set(r.routeId, { validUntil: e.target.value })} aria-label={`Valid until for ${r.label}`} /></td>
                    <td>
                      <div className="num">{r.billed.low !== null ? (r.billed.low === r.billed.high ? m0(r.billed.low) : `${m0(r.billed.low)} – ${m0(r.billed.high!)}`) : "—"}</div>
                      <div className="r-mono">{r.billed.trips} {r.billed.trips === 1 ? "trip" : "trips"} · {r.billed.delivered >= MIN_TRIPS ? "times shown" : `times show after ${MIN_TRIPS} deliveries`}</div>
                    </td>
                    <td>
                      {est ? (
                        <>
                          <div className="num">{m0(est.tripUsd)}</div>
                          <div className="r-mono">
                            {est.fullUsd !== null ? <>full cost {m0(est.fullUsd)} · </> : null}
                            <a href={`/estimates?route=${r.routeId}`}>{est.confidence === "good" ? "Estimator" : `${est.confidence} confidence`}</a>
                          </div>
                        </>
                      ) : <div className="r-mono">not estimated yet</div>}
                    </td>
                    <td className="num">{visits.byRoute[r.routeId] ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="panel-body" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "10px 16px", borderTop: "1px solid var(--rule)" }}>
          <span className="d-hint" style={{ maxWidth: "70ch" }}>
            A route with no price shows &ldquo;on request&rdquo;, and a price past its date goes back to &ldquo;on request&rdquo; by itself. What your trips were billed and what a trip is estimated to cost are only for you; they&apos;re never published. The full cost adds the route&apos;s share of owning costs: salaries, insurance, licences and the like. Usual times and border waits appear once a route has {MIN_TRIPS} delivered trips in the last year.
          </span>
          <button type="button" className="primary" style={{ width: "auto", padding: "11px 26px" }} disabled={saving} onClick={save}>{saving ? "Saving…" : "Save"}</button>
        </div>
        {note ? <div className="panel-body" style={{ paddingTop: 0 }}><div className="note bad" style={{ margin: 0 }}>{note}</div></div> : null}
      </section>
    </div>
  );
}
