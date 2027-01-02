"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/lib/components/Dialog";
import { useCompany } from "@/lib/components/Company";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { dayIn } from "@/lib/format";
import { dayLabel } from "@/lib/reports/periods";
import type { BoardTrip, BootstrapPayload } from "@/lib/types";

// Board -> Share tracking: a trip's link for its customer (app/t/<token>),
// to copy or send on WhatsApp or by email, with what it shows besides the
// status and route. It works until 30 days after delivery; Stop sharing
// ends it at once.

type Lang = "en" | "fr";
type Link = { token: string; showDriver: boolean; showPlates: boolean; showPod: boolean; lang: Lang | null; createdAt: string; views: number; lastViewedAt: string | null };

// Customers in these countries get the message, and the page, in French.
const FRENCH = new Set(["CD", "CG", "RW", "BI", "CM", "CI", "SN", "GA", "TD", "CF", "BJ", "TG", "ML", "BF", "NE", "GN", "MG", "DJ", "KM", "FR", "BE", "CH", "LU", "HT"]);

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function ShareTracking({ trip, data, canShare, onClose }: { trip: BoardTrip; data: BootstrapPayload; canShare: boolean; onClose: () => void }) {
  const company = useCompany();
  const timeZone = useCompanyTimeZone();
  const [state, setState] = useState<{ link: Link | null; deliveredAt: string | null } | "loading" | "error">("loading");
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopped, setStopped] = useState(false);

  // The language it opens in, until one is chosen: French for a customer in
  // a French-speaking country, else English.
  const customer = data.customers.find((c) => c.id === trip.customer_id);
  const byCountry: Lang = FRENCH.has((customer?.country ?? "").toUpperCase()) ? "fr" : "en";

  // Opening it shares the trip: the link is made then, if there isn't one.
  useEffect(() => {
    let current = true;
    (async () => {
      const res = await fetch(`/api/trips/${trip.trip_id}/tracking`, canShare
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lang: byCountry }) }
        : { method: "GET" });
      const body = await res.json().catch(() => ({}));
      if (!current) return;
      if (!res.ok) return setState("error");
      setState({ link: body.link ?? null, deliveredAt: body.deliveredAt ?? trip.actual_delivery_at });
    })().catch(() => { if (current) setState("error"); });
    return () => { current = false; };
  }, [trip.trip_id, trip.actual_delivery_at, canShare, byCountry]);

  const link = typeof state === "object" ? state.link : null;
  const lang: Lang = link?.lang ?? byCountry;
  const french = lang === "fr";
  // A link with its language saved opens in it; one made before it could
  // be chosen carries it in the address.
  const url = link ? `${typeof window !== "undefined" ? window.location.origin : "https://safitms.com"}/t/${link.token}${link.lang ? "" : `?lang=${lang}`}` : "";
  const what = trip.customer_ref ? (french ? `votre expédition ${trip.customer_ref}` : `your shipment ${trip.customer_ref}`) : (french ? `le voyage ${trip.trip_no}` : `trip ${trip.trip_no}`);
  const first = (customer?.contact_name ?? "").trim().split(/\s+/)[0];
  const message = french
    ? `Bonjour${first ? ` ${first}` : ""}, vous pouvez suivre ${what} (${trip.origin} → ${trip.destination}) ici : ${url}\n${company.name}`
    : `Hello${first ? ` ${first}` : ""}, you can follow ${what} (${trip.origin} → ${trip.destination}) here: ${url}\n${company.name}`;
  const phone = (customer?.contact_phone ?? "").replace(/[^\d]/g, "");
  const whatsapp = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
  const mail = `mailto:${customer?.contact_email ?? ""}?subject=${encodeURIComponent(french ? `Suivi : ${trip.customer_ref ?? trip.trip_no}` : `Tracking: ${trip.customer_ref ?? trip.trip_no}`)}&body=${encodeURIComponent(message)}`;
  const deliveredAt = typeof state === "object" ? state.deliveredAt : null;
  const until = deliveredAt ? dayLabel(dayIn(timeZone)(Date.parse(deliveredAt) + 30 * 86_400_000)) : null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      (document.getElementById("trackUrl") as HTMLInputElement | null)?.select();
      toast.message("Select the link and copy it.");
    }
  }

  async function setOption(key: "showDriver" | "showPlates" | "showPod" | "lang", value: boolean | Lang) {
    if (!link) return;
    setBusy(true);
    const res = await fetch(`/api/trips/${trip.trip_id}/tracking`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: value }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(body.error || "Couldn't change it.");
    setState((s) => (typeof s === "object" ? { ...s, link: body.link } : s));
  }

  async function stop() {
    setBusy(true);
    const res = await fetch(`/api/trips/${trip.trip_id}/tracking`, { method: "DELETE" });
    setBusy(false);
    setConfirmStop(false);
    if (!res.ok) return toast.error("Couldn't stop it.");
    setStopped(true);
    setState((s) => (typeof s === "object" ? { ...s, link: null } : s));
    toast.success("Sharing stopped. The link now says it has ended.");
  }

  async function shareAgain() {
    setBusy(true);
    const res = await fetch(`/api/trips/${trip.trip_id}/tracking`, { method: "POST" });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(body.error || "Couldn't share it.");
    setStopped(false);
    setState((s) => (typeof s === "object" ? { ...s, link: body.link } : s));
  }

  const options: { key: "showPlates" | "showDriver" | "showPod"; label: string; sub?: string }[] = [
    { key: "showPlates", label: "Truck and trailer plates, container and seal", sub: "Handy at the consignee's gate" },
    { key: "showDriver", label: "Driver's name", sub: "Never the driver's phone" },
    { key: "showPod", label: "The signed POD, once it's in" },
  ];

  return (
    <AppDialog
      kicker={trip.trip_no}
      title="Share tracking with the customer"
      sub={`${trip.customer}${trip.customer_ref ? ` · ${trip.customer_ref}` : ""} · ${trip.origin} → ${trip.destination}`}
      busy={busy}
      onClose={onClose}
      className="sh-dialog"
      foot={
        link && canShare ? (
          confirmStop ? (
            <>
              <span className="rec-warn" role="alert">Stop sharing? The link will say it has ended.</span>
              <div className="rec-btns">
                <button type="button" className="rec-btn" onClick={() => setConfirmStop(false)} disabled={busy}>Keep sharing</button>
                <button type="button" className="rec-btn bad" onClick={stop} disabled={busy}>Stop sharing</button>
              </div>
            </>
          ) : (
            <>
              <button type="button" className="rec-btn link-bad" onClick={() => setConfirmStop(true)} disabled={busy}>Stop sharing</button>
              <div className="rec-btns">
                <button type="button" className="rec-btn main" onClick={onClose}>Done</button>
              </div>
            </>
          )
        ) : (
          <>
            <span />
            <div className="rec-btns"><button type="button" className="rec-btn" onClick={onClose}>Close</button></div>
          </>
        )
      }
    >
      <div className="sh-body">
        {state === "loading" ? (
          <p className="d-hint">Making the link…</p>
        ) : state === "error" ? (
          <p className="note bad">Couldn&apos;t open the link. Try again.</p>
        ) : !link ? (
          <div className="sh-sec">
            <p>{stopped ? "Sharing is stopped. The old link now says it has ended." : "This trip isn't shared with its customer."}</p>
            {canShare ? <button type="button" className="rec-btn main" onClick={shareAgain} disabled={busy}>Share again with a new link</button> : null}
          </div>
        ) : (
          <>
            <section className="sh-sec">
              <div className="rec-kicker">The link</div>
              <div className="sh-link">
                <label htmlFor="trackUrl" className="sr-only">Tracking link</label>
                <input id="trackUrl" type="text" readOnly value={url} onFocus={(e) => e.target.select()} />
                <button type="button" className="rec-btn" onClick={copy}>Copy</button>
                <a className="rec-btn sh-open" href={url} target="_blank" rel="noopener">Open</a>
              </div>
              <div className="d-hint">
                {link.views ? `Opened ${link.views} time${link.views === 1 ? "" : "s"}, last on ${when(link.lastViewedAt!)}.` : "Not opened yet."}
                {" "}{until ? `Works until ${until}, 30 days after delivery.` : "Works until 30 days after delivery."}
              </div>
              <div className="sh-lang">
                <span className="sh-lang-k" id="shLangK">Language</span>
                <div className="when-seg" role="group" aria-labelledby="shLangK">
                  {(["en", "fr"] as const).map((l) => (
                    <button
                      key={l}
                      type="button"
                      aria-pressed={lang === l}
                      className={lang === l ? "on" : undefined}
                      disabled={!canShare || busy}
                      onClick={() => { if (lang !== l || !link.lang) void setOption("lang", l); }}
                    >
                      {l === "en" ? "English" : "Français"}
                    </button>
                  ))}
                </div>
                <span className="d-hint">
                  {link.lang ? "The page and the message are in this language. The customer can still switch on the page." : `Suggested from ${trip.customer}'s country.`}
                </span>
              </div>
            </section>

            <section className="sh-sec">
              <div className="rec-kicker">Send it</div>
              <pre className="sh-msg">{message}</pre>
              <div className="sh-btns">
                <a className="rec-btn main" href={whatsapp} target="_blank" rel="noopener">
                  {phone ? `Send on WhatsApp to ${customer?.contact_phone}` : "Send on WhatsApp"}
                </a>
                <a className="rec-btn" href={mail}>{customer?.contact_email ? `Email ${customer.contact_email}` : "Email it"}</a>
              </div>
              {!phone ? <div className="d-hint">No phone on file for {trip.customer}: WhatsApp will ask who to send it to. Add it in Admin → Customers.</div> : null}
            </section>

            <section className="sh-sec">
              <div className="rec-kicker">What the customer sees</div>
              <ul className="sh-opts">
                <li><span className="sh-always">✓</span>Status, each step with its time, border times and the expected delivery date</li>
                <li><span className="sh-always">✓</span>Notes you mark &quot;Share with the customer&quot; (in the trip&apos;s Notes)</li>
                {options.map((o) => (
                  <li key={o.key}>
                    <label>
                      <input type="checkbox" checked={link[o.key]} disabled={!canShare || busy} onChange={(e) => setOption(o.key, e.target.checked)} />
                      <span>{o.label}{o.sub ? <span className="d-hint"> · {o.sub}</span> : null}</span>
                    </label>
                  </li>
                ))}
                <li className="sh-never"><span className="sh-always">—</span>Never prices, costs, invoices, internal notes or other trips</li>
              </ul>
            </section>
          </>
        )}
      </div>
    </AppDialog>
  );
}
