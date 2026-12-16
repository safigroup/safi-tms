import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { COPY } from "@/lib/quotes/copy";
import { loadQuotePage } from "@/lib/quotes/public";
import { QuoteFooter, QuoteHeader, quoteLang, withLang } from "../../parts";
import { QuoteForm } from "../../QuoteForm";
import { ViewCounter } from "../../ViewCounter";
import s from "../../quote.module.css";

// One published route: its "from" price, how long it usually takes and
// what each border usually costs in time (lib/quotes/stats.ts), what the
// shipper should have ready, and the quote request form.

type Props = { params: Promise<{ org: string; route: string }>; searchParams: Promise<{ lang?: string | string[] }> };

async function find(org: string, slug: string) {
  const page = await loadQuotePage(org);
  const route = page?.routes.find((r) => r.slug === slug);
  return page && route ? { page, route } : null;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { org, route: slug } = await params;
  const found = await find(org, slug);
  if (!found) return { title: "Not found" };
  const { page, route } = found;
  const lang = await quoteLang((await searchParams).lang);
  const t = COPY[lang];
  const title = t.metaRoute(route.from, route.to, page.company.name);
  const description = t.metaRouteDesc(
    route.from,
    route.to,
    route.stats ? t.range(route.stats.daysLow, route.stats.daysHigh, lang) : null,
    route.priceFromUsd !== null ? t.usd(route.priceFromUsd, lang) : null,
  );
  const path = `/q/${page.slug}/${route.slug}`;
  return {
    title,
    description,
    alternates: { canonical: withLang(path, lang), languages: { en: path, fr: `${path}?lang=fr`, "x-default": path } },
    openGraph: { title, description, url: withLang(path, lang), siteName: page.company.name, type: "website", locale: lang === "fr" ? "fr_FR" : "en_GB" },
  };
}

export default async function RouteQuotePage({ params, searchParams }: Props) {
  const { org, route: slug } = await params;
  const found = await find(org, slug);
  if (!found) notFound();
  const { page, route } = found;
  const lang = await quoteLang((await searchParams).lang);
  const t = COPY[lang];
  const path = `/q/${page.slug}/${route.slug}`;
  const label = `${route.from} → ${route.to}`;
  const waits = new Map((route.stats?.borders ?? []).map((b) => [b.name, b]));
  const time = route.stats ? t.range(route.stats.daysLow, route.stats.daysHigh, lang) : null;
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host") ?? "safitms.com"}`;

  return (
    <div className={s.page} lang={lang}>
      <QuoteHeader page={page} lang={lang} path={path} cta={false} />
      <main className={`${s.wrap} ${s.main}`}>
        <div className={s.crumb} role="navigation" aria-label="Breadcrumb">
          <Link href={withLang(`/q/${page.slug}`, lang)}>{t.allRoutes}</Link> › {label}
        </div>
        <div className={s.cols}>
          <div className={s.colMain}>
            <section className={s.band}>
              <div className={s.kicker}>{t.routeKicker}</div>
              <h1 className={s.title}>{t.routeTitle(route.from, route.to)}</h1>
              <div className={s.figs}>
                <div className={s.fig}>
                  <div className={s.figK}>{route.priceFromUsd !== null ? t.from : t.price}</div>
                  <div className={`${s.figV} ${s.good}`}>{route.priceFromUsd !== null ? t.usd(route.priceFromUsd, lang) : t.onRequest}</div>
                  <div className={s.figN}>{[t.perTruck, route.validUntil ? t.validUntil(t.day(route.validUntil, lang)) : null].filter(Boolean).join(" · ")}</div>
                </div>
                <div className={s.fig}>
                  <div className={s.figK}>{t.usuallyTakes}</div>
                  <div className={s.figV}>{time ?? "—"}</div>
                  <div className={s.figN}>{time ? t.loadToDelivery : t.notYet}</div>
                </div>
                <div className={s.fig}>
                  <div className={s.figK}>{t.distance}</div>
                  <div className={s.figV}>{route.distanceKm ? t.km(route.distanceKm, lang) : "—"}</div>
                  <div className={s.figN}>{t.crossings(route.borders.length)}</div>
                </div>
              </div>
            </section>

            <section className={s.section} aria-labelledby="route">
              <h2 className={s.h2} id="route">{t.theRoute}</h2>
              <div className={s.panel}>
                <ol className={s.stops} style={{ ["--edge" as string]: `${50 / (route.borders.length + 2)}%` }}>
                  <li className={s.stop}>
                    <span className={s.dot} aria-hidden="true" />
                    <span className={s.stopName}>{route.from}</span>
                    <span className={s.stopWhat}>{t.loading}</span>
                    <span className={s.stopTime}>{t.dayOne}</span>
                  </li>
                  {route.borders.map((b) => {
                    const w = waits.get(b);
                    return (
                      <li key={b} className={s.stop}>
                        <span className={`${s.dot} ${s.border}`} aria-hidden="true" />
                        <span className={s.stopName}>{b}</span>
                        <span className={s.stopWhat}>{t.border}</span>
                        <span className={s.stopTime}>{w?.hours != null ? t.atBorder(t.wait(w.hours, lang)) : " "}</span>
                      </li>
                    );
                  })}
                  <li className={s.stop}>
                    <span className={`${s.dot} ${s.end}`} aria-hidden="true" />
                    <span className={s.stopName}>{route.to}</span>
                    <span className={s.stopWhat}>{t.delivery}</span>
                    <span className={s.stopTime}>{time ? t.dayRange(time) : " "}</span>
                  </li>
                </ol>
              </div>
            </section>

            {route.stats && route.borders.length ? (
              <section className={s.section} aria-labelledby="borders">
                <h2 className={s.h2} id="borders">{t.bordersTitle}</h2>
                <table className={s.table}>
                  <thead>
                    <tr><th scope="col">{t.borderCol}</th><th scope="col">{t.usuallyCol}</th><th scope="col" className={s.right}>{t.measuredCol}</th></tr>
                  </thead>
                  <tbody>
                    {route.stats.borders.map((b) => (
                      <tr key={b.name}>
                        <th scope="row">{b.name}</th>
                        <td className={b.hours != null ? s.num : s.muted}>{b.hours != null ? t.wait(b.hours, lang) : t.notEnough}</td>
                        <td className={`${s.num} ${s.right}`}>{b.crossings}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className={s.note}>{t.bordersNote}</p>
              </section>
            ) : null}

            <section className={s.panel} aria-labelledby="need">
              <h2 className={s.h2} id="need" style={{ fontSize: 17, marginBottom: 8 }}>{t.needTitle}</h2>
              <ul className={s.list}>{t.need.map((n) => <li key={n}>{n}</li>)}</ul>
            </section>
            <p className={s.note}>{t.priceNote}</p>
          </div>

          <aside className={s.colSide} aria-label={t.form.title}>
            <QuoteForm
              page={page.slug}
              route={route.slug}
              lang={lang}
              company={page.company.name}
              routeLabel={label}
              shareUrl={`${origin}${withLang(path, lang)}`}
            />
          </aside>
        </div>
      </main>
      <QuoteFooter page={page} lang={lang} />
      <ViewCounter page={page.slug} route={route.slug} />
    </div>
  );
}
