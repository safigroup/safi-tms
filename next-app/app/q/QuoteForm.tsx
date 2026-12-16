"use client";

import { useState, type FormEvent } from "react";
import { COPY, type QuoteLang } from "@/lib/quotes/copy";
import s from "./quote.module.css";

// A route page's quote request form: posts to /api/quote-requests, then
// thanks the visitor with the request's reference.
export function QuoteForm({ page, route, lang, company, routeLabel, shareUrl }: {
  page: string;
  route: string;
  lang: QuoteLang;
  company: string;
  routeLabel: string;
  shareUrl: string;
}) {
  const f = COPY[lang].form;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ref, setRef] = useState<string | null>(null);

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const v = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";
    setSending(true);
    setError(null);
    const res = await fetch("/api/quote-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        page,
        route,
        cargo: v("cargo"),
        packing: v("packing"),
        weightT: v("weight"),
        readyOn: v("ready"),
        name: v("name"),
        company: v("company"),
        phone: v("phone"),
        email: v("email"),
        message: v("message"),
        website: v("website"),
        lang,
        source: document.referrer ? (() => { try { return new URL(document.referrer).host; } catch { return null; } })() : null,
      }),
    }).catch(() => null);
    setSending(false);
    const body = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return setError(f.errors[body.error] ?? f.errors.failed);
    setRef(body.ref);
    form.reset();
  }

  if (ref) {
    return (
      <div className={s.done} role="status">
        <span className={s.tick} aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </span>
        <h2 className={s.formTitle}>{f.sentTitle}</h2>
        <p style={{ margin: 0 }}>{f.sentText(company, routeLabel)}</p>
        <div className={s.ref}>{f.reference} {ref}</div>
        <a className={s.btn} href={`https://wa.me/?text=${encodeURIComponent(`${routeLabel}: ${shareUrl}`)}`} target="_blank" rel="noopener noreferrer">{f.share}</a>
        <button type="button" className={s.linkBtn} onClick={() => setRef(null)}>{f.another}</button>
      </div>
    );
  }

  return (
    <form className={s.form} onSubmit={send} noValidate>
      <div>
        <h2 className={s.formTitle}>{f.title}</h2>
        <p className={s.formLead}>{f.lead}</p>
      </div>
      {error ? <div className={s.error} role="alert">{error}</div> : null}
      <label className={s.field}>{f.cargo}<input name="cargo" type="text" placeholder={f.cargoHint} maxLength={200} required /></label>
      <div className={s.two}>
        <label className={s.field}>{f.packing}
          <select name="packing" defaultValue="container_40">
            {(Object.entries(f.packings) as [string, string][]).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
        <label className={s.field}>{f.weight}<input name="weight" type="number" inputMode="decimal" min="0" max="100" step="0.1" /></label>
      </div>
      <label className={s.field}>{f.ready}<input name="ready" type="date" /></label>
      <label className={s.field}>{f.name}<input name="name" type="text" autoComplete="name" maxLength={120} required /></label>
      <label className={s.field}>{f.company} <span className={s.opt}>{f.optional}</span><input name="company" type="text" autoComplete="organization" maxLength={160} /></label>
      <label className={s.field}>{f.phone}<input name="phone" type="tel" autoComplete="tel" maxLength={40} required /></label>
      <label className={s.field}>{f.email} <span className={s.opt}>{f.optional}</span><input name="email" type="email" autoComplete="email" maxLength={254} /></label>
      <label className={s.field}>{f.message} <span className={s.opt}>{f.optional}</span><textarea name="message" rows={3} maxLength={2000} /></label>
      <div className={s.hp} aria-hidden="true"><label>Website<input name="website" type="text" tabIndex={-1} autoComplete="off" /></label></div>
      <button type="submit" className={s.submit} disabled={sending}>{sending ? f.sending : f.send}</button>
      <p className={s.note}>{f.privacy(company)}</p>
    </form>
  );
}
