import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { COPY } from "@/lib/quotes/copy";
import { loadQuotePage } from "@/lib/quotes/public";
import { QuoteFooter, QuoteHeader, quoteLang, withLang } from "../parts";
import { ViewCounter } from "../ViewCounter";
import s from "../quote.module.css";

// A company's public quote page: every route it publishes, with its "from"
// price and usual time (lib/quotes/public.ts). Anyone can open it.

type Props = { params: Promise<{ org: string }>; searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { org } = await params;
  const page = await loadQuotePage(org);
  if (!page) return { title: "Not found" };
  const lang = await quoteLang((await searchParams).lang);
  const t = COPY[lang];
  const title = t.metaCompany(page.company.name);
  const description = t.metaCompanyDesc(page.company.name, page.routes.length);
  const path = `/q/${page.slug}`;
  return {
    title,
    description,
    alternates: { canonical: withLang(path, lang), languages: { en: path, fr: `${path}?lang=fr`, "x-default": path } },
    openGraph: { title, description, url: withLang(path, lang), siteName: page.company.name, type: "website", locale: lang === "fr" ? "fr_FR" : "en_GB" },
  };
}

export default async function CompanyQuotePage({ params, searchParams }: Props) {
  const { org } = await params;
  const page = await loadQuotePage(org);
  if (!page) notFound();
  const lang = await quoteLang((await searchParams).lang);
  const t = COPY[lang];
  const priced = page.routes.filter((r) => r.priceFromUsd !== null && r.validUntil);
  const validUntil = priced.map((r) => r.validUntil!).sort()[0] ?? null;
  const trips = page.routes.reduce((n, r) => n + (r.stats?.trips ?? 0), 0);

  return (
    <div className={s.page} lang={lang}>
      <QuoteHeader page={page} lang={lang} path={`/q/${page.slug}`} cta />
      <main className={`${s.wrap} ${s.main}`}>
        <section className={s.band}>
          <div className={s.kicker}>{t.companyKicker}</div>
          <h1 className={s.title}>{t.companyTitle(page.company.name)}</h1>
          <p className={s.lead}>{t.companyLead}</p>
          <div className={s.figs}>
            <div className={s.fig}>
              <div className={s.figK}>{t.routesCount}</div>
              <div className={s.figV}>{page.routes.length}</div>
            </div>
            <div className={s.fig}>
              <div className={s.figK}>{t.tripsBehind}</div>
              <div className={`${s.figV} ${s.good}`}>{trips || "—"}</div>
            </div>
            <div className={s.fig}>
              <div className={s.figK}>{t.pricesValid}</div>
              <div className={s.figV}>{validUntil ? t.day(validUntil, lang) : "—"}</div>
              <div className={s.figN}>{t.perTruck}</div>
            </div>
          </div>
        </section>

        <section className={s.section} aria-labelledby="routes">
          <h2 className={s.h2} id="routes">{t.ourRoutes}</h2>
          {page.routes.length ? (
            <div className={s.cards}>
              {page.routes.map((r) => (
                <Link key={r.slug} href={withLang(`/q/${page.slug}/${r.slug}`, lang)} className={s.card}>
                  <div className={s.cardTop}>
                    <div style={{ minWidth: 0 }}>
                      <span className={s.cardRoute}>{r.from} → {r.to}</span>
                      <span className={s.cardVia}>
                        {[r.borders.length ? `${t.via} ${r.borders.join(", ")}` : null, r.distanceKm ? t.km(r.distanceKm, lang) : null].filter(Boolean).join(" · ")}
                      </span>
                    </div>
                    <div className={s.cardPrice}>
                      <span className={s.priceK}>{r.priceFromUsd !== null ? t.from : t.price}</span>
                      <span className={s.priceV}>{r.priceFromUsd !== null ? t.usd(r.priceFromUsd, lang) : t.onRequest}</span>
                    </div>
                  </div>
                  {r.stats ? (
                    <div className={s.pills}><span className={s.pill}>{t.usually(t.range(r.stats.daysLow, r.stats.daysHigh, lang))}</span></div>
                  ) : null}
                  <div className={s.cardFoot}>
                    <span>{r.stats ? t.basedOn(r.stats.trips) : t.notYet}</span>
                    <span className={s.cardGo}>{t.seeRoute}</span>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <p className={s.note}>{t.noRoutes}</p>
          )}
          <p className={s.note}>{t.priceNote}</p>
        </section>

        <section className={s.steps} aria-label={t.form.title}>
          {t.steps.map(([title, text], i) => (
            <div key={title} className={s.step}>
              <span className={s.stepN}>{i + 1}</span>
              <span className={s.stepT}>{title}</span>
              <span className={s.stepD}>{text}</span>
            </div>
          ))}
        </section>
      </main>
      <QuoteFooter page={page} lang={lang} />
      <ViewCounter page={page.slug} />
    </div>
  );
}
