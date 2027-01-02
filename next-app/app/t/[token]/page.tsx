import type { Metadata } from "next";
import type { CSSProperties } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { waitLabel } from "@/lib/format";
import { TRACK_COPY, type TrackCopy, type TrackLang } from "@/lib/tracking/copy";
import { loadTracking, type TrackingCompany, type TrackingPage } from "@/lib/tracking/public";
import { quoteLang } from "../../q/parts";
import { TrackViewCounter } from "../ViewCounter";
import s from "../track.module.css";

// A customer's tracking page for one trip (lib/tracking/public.ts): where
// it is, when it's expected, its steps, the notes the company shared and,
// once delivered, the signed POD. Anyone with the link can open it; search
// engines are asked to leave it alone.

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string | string[] }> };

const LOCALE: Record<TrackLang, string> = { en: "en-GB", fr: "fr-FR" };

// Dates and times on the company's clock.
function formats(lang: TrackLang, timeZone: string) {
  const day = new Intl.DateTimeFormat(LOCALE[lang], { day: "numeric", month: "short", timeZone });
  const dayYear = new Intl.DateTimeFormat(LOCALE[lang], { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const time = new Intl.DateTimeFormat(LOCALE[lang], { hour: "2-digit", minute: "2-digit", timeZone });
  return {
    // A moment: "21 Dec, 09:10" / "21 déc., 09:10".
    when: (iso: string) => `${day.format(new Date(iso))}, ${time.format(new Date(iso))}`,
    // A calendar day (YYYY-MM-DD): "2 Jan 2027".
    date: (d: string) => dayYear.format(new Date(`${d}T00:00:00Z`)),
  };
}

function agoLabel(iso: string, t: TrackCopy, lang: TrackLang) {
  const label = waitLabel(iso, Date.now());
  if (label === "under 1h") return t.justNow;
  return t.ago(lang === "fr" ? label.replace(/(\d+)d/g, "$1 j").replace(/(\d+)h/g, "$1 h") : label);
}

// What the band says: where the trip is, in a sentence.
function headline(p: TrackingPage, t: TrackCopy, f: ReturnType<typeof formats>) {
  if (p.stage === "booked") return t.booked(p.plannedLoad ? f.date(p.plannedLoad) : null);
  if (p.stage === "loading") return t.loading(p.origin);
  if (p.stage === "border") {
    const here = [...p.crossings].reverse().find((c) => c.arrivedAt && !c.clearedAt);
    return t.atBorder(here?.name ?? p.crossings.find((c) => !c.clearedAt)?.name ?? "");
  }
  if (p.stage === "road") {
    const next = p.crossings.find((c) => !c.clearedAt)?.name ?? p.destination;
    const last = [...p.crossings].reverse().find((c) => c.clearedAt)?.name;
    return last && next !== p.destination ? t.heading(next, last) : t.onRoad(next);
  }
  return t.delivered(p.destination, p.deliveredAt ? f.when(p.deliveredAt) : "");
}

// ?lang= in the address wins (the visitor switched), then the language the
// link was shared in, then the visitor's own choice or browser.
async function langFor(param: string | string[] | undefined, page: { lang: TrackLang | null } | null): Promise<TrackLang> {
  if (param === "en" || param === "fr") return param;
  return page?.lang ?? quoteLang(undefined);
}

const placeOf = (timeZone: string) => timeZone.split("/").pop()!.replace(/_/g, " ");

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { token } = await params;
  const page = await loadTracking(token);
  const lang = await langFor((await searchParams).lang, page);
  const t = TRACK_COPY[lang];
  const robots = { index: false, follow: false };
  if (!page || page.ended) return { title: t.endedTitle, robots };
  const f = formats(lang, page.company.timeZone);
  const title = t.metaTitle(page.ref ?? page.tripNo, page.company.name);
  const description = [headline(page, t, f), page.stage !== "delivered" && page.plannedEta ? `${t.expected}: ${page.late ? t.toConfirm : t.around(f.date(page.plannedEta))}` : null].filter(Boolean).join(" · ");
  return { title, description, robots, openGraph: { title, description, siteName: page.company.name, type: "website", locale: lang === "fr" ? "fr_FR" : "en_GB" } };
}

export default async function TrackingPageView({ params, searchParams }: Props) {
  const { token } = await params;
  const page = await loadTracking(token);
  if (!page) notFound();
  const lang = await langFor((await searchParams).lang, page);
  const t = TRACK_COPY[lang];
  const path = `/t/${token}`;

  if (page.ended) {
    return (
      <div className={s.page} lang={lang}>
        <Header company={page.company} t={t} path={path} lang={lang} />
        <main className={`${s.wrap} ${s.main}`}>
          <section className={s.panel}>
            <h1 className={s.endTitle}>{t.endedTitle}</h1>
            <p className={s.note}>{t.endedBody(page.company?.name ?? "the company")}</p>
            {page.company ? <Contact company={page.company} t={t} /> : null}
          </section>
        </main>
        <Footer t={t} />
      </div>
    );
  }

  const f = formats(lang, page.company.timeZone);
  const delivered = page.stage === "delivered";
  const accent = page.company.color ? ({ "--track-accent": page.company.color } as CSSProperties) : undefined;

  return (
    <div className={s.page} lang={lang} style={accent}>
      <TrackViewCounter token={token} />
      <Header company={page.company} t={t} path={path} lang={lang} />
      <main className={`${s.wrap} ${s.main}`}>
        <section className={s.band}>
          <div className={s.pills}>
            <span className={s.pill}>{t.pill[page.stage]}</span>
            {page.stage === "loading" || page.stage === "road" || page.stage === "border" ? (
              <span className={`${s.pill} ${page.late ? s.pillLate : s.pillGood}`}>{page.late ? t.late : t.onTime}</span>
            ) : null}
          </div>
          <h1 className={s.title}>{headline(page, t, f)}</h1>
          <div className={s.figs}>
            <div className={s.fig}>
              <div className={s.figK}>{delivered ? t.pill.delivered : t.expected}</div>
              <div className={s.figV}>
                {delivered ? (page.deliveredAt ? f.when(page.deliveredAt) : "—") : page.late ? t.toConfirm : page.plannedEta ? t.around(f.date(page.plannedEta)) : "—"}
              </div>
              {page.late && page.plannedEta ? <div className={s.figN}>{t.wasExpected(f.date(page.plannedEta))}</div> : null}
            </div>
            <div className={s.fig}>
              <div className={s.figK}>{t.lastUpdate}</div>
              <div className={s.figV}>{page.lastUpdate ? f.when(page.lastUpdate) : "—"}</div>
              {page.lastUpdate ? <div className={s.figN}>{agoLabel(page.lastUpdate, t, lang)}</div> : null}
            </div>
          </div>
        </section>

        <RouteLine page={page} t={t} />

        <div className={s.cols}>
          <div className={s.colMain}>
            <section className={s.panel} aria-labelledby="tk-progress">
              <h2 id="tk-progress" className={s.k}>{t.progress}</h2>
              <ol className={s.steps}>
                <Step done={!!page.loadingAt} title={t.loadedAt(page.origin)} sub={page.loadingAt ? f.when(page.loadingAt) : page.plannedLoad ? t.booked(f.date(page.plannedLoad)) : null} />
                <Step done={!!page.departedAt} title={t.left(page.origin)} sub={page.departedAt ? f.when(page.departedAt) : null} />
                {page.crossings.map((c, i) => {
                  const here = !!c.arrivedAt && !c.clearedAt;
                  const parts = c.clearedAt
                    ? [c.arrivedAt ? t.arrived(f.when(c.arrivedAt)) : null, t.cleared(f.when(c.clearedAt)), c.arrivedAt ? t.atTheBorder(t.spent((Date.parse(c.clearedAt) - Date.parse(c.arrivedAt)) / 3_600_000, lang)) : null]
                    : here
                      ? [t.hereSince(f.when(c.arrivedAt!)), c.usualHours ? t.usualWait(t.wait(c.usualHours, lang)) : null]
                      : [c.usualHours ? t.usualWait(t.wait(c.usualHours, lang)) : null];
                  return <Step key={i} done={!!c.clearedAt} here={here} title={t.borderTitle(c.name)} sub={parts.filter(Boolean).join(" · ") || null} />;
                })}
                <Step
                  done={delivered}
                  title={delivered ? t.deliveredAt(page.destination) : t.deliveryAt(page.destination)}
                  sub={delivered ? (page.deliveredAt ? f.when(page.deliveredAt) : null) : page.plannedEta ? (page.late ? t.wasDue(f.date(page.plannedEta)) : t.expectedAround(f.date(page.plannedEta))) : null}
                />
                {delivered ? <Step done={!!page.podAt} title={t.podIn} sub={page.podAt ? f.when(page.podAt) : null} /> : null}
              </ol>
              {page.pod ? (
                <a className={s.btn} href={`${path}/pod`} target="_blank" rel="noopener">{t.viewPod}</a>
              ) : null}
            </section>
          </div>
          <div className={s.colSide}>
            {page.notes.length ? (
              <section className={s.panel} aria-labelledby="tk-updates">
                <h2 id="tk-updates" className={s.k}>{t.updates(page.company.name)}</h2>
                <ul className={s.notes}>
                  {page.notes.map((n, i) => (
                    <li key={i}>
                      <time dateTime={n.at} className={s.noteAt}>{f.when(n.at)}</time>
                      <p className={s.noteBody}>{n.body}</p>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section className={s.panel} aria-labelledby="tk-ship">
              <h2 id="tk-ship" className={s.k}>{t.shipment}</h2>
              <dl className={s.kv}>
                <div className={s.wide}><dt>{t.for}</dt><dd>{page.customer}</dd></div>
                {page.ref ? <div><dt>{t.yourRef}</dt><dd className={s.mono}>{page.ref}</dd></div> : null}
                <div><dt>{t.trip}</dt><dd className={s.mono}>{page.tripNo}</dd></div>
                {page.cargo ? <div className={s.wide}><dt>{t.cargo}</dt><dd>{page.cargo}</dd></div> : null}
                {page.container ? <div><dt>{t.container}</dt><dd className={s.mono}>{page.container}</dd></div> : null}
                {page.seal ? <div><dt>{t.seal}</dt><dd className={s.mono}>{page.seal}</dd></div> : null}
                {page.truck ? <div><dt>{t.truck}</dt><dd className={s.mono}>{page.truck}</dd></div> : null}
                {page.trailer ? <div><dt>{t.trailer}</dt><dd className={s.mono}>{page.trailer}</dd></div> : null}
                {page.driver ? <div className={s.wide}><dt>{t.driver}</dt><dd>{page.driver}</dd></div> : null}
              </dl>
            </section>
            <section className={s.aside}>
              <Contact company={page.company} t={t} />
              <p className={s.note}>{t.times(placeOf(page.company.timeZone))} {t.onlyThis}</p>
              <p className={s.note}>{page.worksUntil ? t.worksUntil(f.date(page.worksUntil)) : t.worksAfter}</p>
            </section>
          </div>
        </div>
      </main>
      <Footer t={t} />
    </div>
  );
}

// "DH" for "Demo Haulage Ltd": the mark beside the name when there's no logo.
const initials = (name: string) =>
  name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w) && !/^(ltd|limited|and|sarl|plc|the|of)$/i.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || name.slice(0, 2).toUpperCase();

function Header({ company, t, path, lang }: { company: TrackingCompany | null; t: TrackCopy; path: string; lang: TrackLang }) {
  const other: TrackLang = lang === "fr" ? "en" : "fr";
  return (
    <header className={s.head}>
      <div className={`${s.wrap} ${s.headIn}`}>
        <div className={s.brand}>
          {company?.logo ? (
            // A data URL from Admin -> Company, already scaled down.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={company.logo} alt="" className={s.logo} />
          ) : (
            <span className={s.mark} aria-hidden="true">{initials(company?.name ?? "Safi TMS")}</span>
          )}
          <span>
            <span className={s.brandName}>{company?.name ?? "Safi TMS"}</span>
            <span className={s.brandSub}>{t.kicker}</span>
          </span>
        </div>
        <Link href={`${path}?lang=${other}`} className={s.lang} hrefLang={other} lang={other}>{t.langSwitch}</Link>
      </div>
    </header>
  );
}

function Contact({ company, t }: { company: TrackingCompany; t: TrackCopy }) {
  if (!company.phone && !company.email) return null;
  return (
    <p className={s.contact}>
      {t.questions(company.name)}{" "}
      {company.phone ? <span className={s.copyable}>{company.phone}</span> : null}
      {company.phone && company.email ? " · " : null}
      {company.email ? <span className={s.copyable}>{company.email}</span> : null}
    </p>
  );
}

function Footer({ t }: { t: TrackCopy }) {
  return (
    <div className={s.wrap}>
      <footer className={s.foot}>
        <span>{t.trackedWith} <Link href="/">Safi TMS</Link></span>
      </footer>
    </div>
  );
}

function Step({ done, here, title, sub }: { done: boolean; here?: boolean; title: string; sub: string | null }) {
  return (
    <li className={`${s.step} ${done ? s.done : here ? s.here : ""}`}>
      <span className={s.mk} aria-hidden="true">{done ? "✓" : here ? "•" : ""}</span>
      <div>
        <div className={s.stepT}>{title}</div>
        {sub ? <div className={s.stepS}>{sub}</div> : null}
      </div>
    </li>
  );
}

// Origin, each border, destination, with how far the truck has got.
function RouteLine({ page, t }: { page: TrackingPage; t: TrackCopy }) {
  const stops = [
    { name: page.origin, passed: !!page.departedAt || page.stage === "delivered", here: page.stage === "loading" || page.stage === "booked", border: false },
    ...page.crossings.map((c) => ({ name: c.name, passed: !!c.clearedAt, here: !!c.arrivedAt && !c.clearedAt, border: true })),
    { name: page.destination, passed: page.stage === "delivered", here: false, border: false },
  ];
  return (
    <section className={s.panel} aria-label={t.route}>
      <ol className={s.line} style={{ "--n": stops.length } as CSSProperties}>
        {stops.map((st, i) => (
          <li key={i} className={`${s.stop} ${st.passed ? s.passed : ""} ${st.here ? s.at : ""} ${st.border ? s.isBorder : ""}`}>
            <span className={s.dot} aria-hidden="true" />
            <span className={s.stopName}>{st.name}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
