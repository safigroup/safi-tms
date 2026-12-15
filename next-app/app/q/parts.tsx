import { cookies, headers } from "next/headers";
import Link from "next/link";
import { LANG_COOKIE } from "@/app/_landing/copy";
import { COPY, type QuoteLang } from "@/lib/quotes/copy";
import type { PublicQuotePage } from "@/lib/quotes/public";
import s from "./quote.module.css";

// Shared by the public quote pages (app/q/[org] and its routes).

// ?lang= in the link wins (so a shared French link stays French), then the
// visitor's own choice on the landing page, then the browser's language.
export async function quoteLang(param: string | string[] | undefined): Promise<QuoteLang> {
  if (param === "fr" || param === "en") return param;
  const stored = (await cookies()).get(LANG_COOKIE)?.value;
  if (stored === "en" || stored === "fr") return stored;
  const accept = (await headers()).get("accept-language") ?? "";
  return accept.trim().toLowerCase().startsWith("fr") ? "fr" : "en";
}

export const withLang = (path: string, lang: QuoteLang) => (lang === "fr" ? `${path}?lang=fr` : path);

// "DH" for "Demo Haulage Ltd": the mark beside the name.
const initials = (name: string) =>
  name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w) && !/^(ltd|limited|and|sarl|plc|the|of)$/i.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || name.slice(0, 2).toUpperCase();

export function QuoteHeader({ page, lang, path, cta }: { page: PublicQuotePage; lang: QuoteLang; path: string; cta: boolean }) {
  const t = COPY[lang];
  const other: QuoteLang = lang === "fr" ? "en" : "fr";
  return (
    <header className={s.head}>
      <div className={`${s.wrap} ${s.headIn}`}>
        <Link href={withLang(`/q/${page.slug}`, lang)} className={s.brand}>
          <span className={s.mark} aria-hidden="true">{initials(page.company.name)}</span>
          <span>
            <span className={s.brandName}>{page.company.name}</span>
            <span className={s.brandSub}>{t.routeKicker}</span>
          </span>
        </Link>
        <div className={s.headActions}>
          <Link href={`${path}?lang=${other}`} className={s.lang} hrefLang={other} lang={other}>{t.langSwitch}</Link>
          {page.company.phone ? <a className={s.btn} href={`tel:${page.company.phone.replace(/[^\d+]/g, "")}`}>{page.company.phone}</a> : null}
          {cta && page.routes.length ? <Link className={`${s.btn} ${s.btnPrimary}`} href={withLang(`/q/${page.slug}/${page.routes[0].slug}`, lang)}>{t.form.title}</Link> : null}
        </div>
      </div>
    </header>
  );
}

export function QuoteFooter({ page, lang }: { page: PublicQuotePage; lang: QuoteLang }) {
  const t = COPY[lang];
  const contact = [page.company.name, page.company.address?.split("\n").join(", "), page.company.phone, page.company.email].filter(Boolean).join(" · ");
  return (
    <div className={s.wrap}>
      <footer className={s.foot}>
        <span>{contact}</span>
        <span>{t.poweredBy} <Link href="/">Safi TMS</Link>, {t.software}</span>
      </footer>
    </div>
  );
}
