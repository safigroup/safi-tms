"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

// How pages look while they load, in place of the old spinner card:
//
// - PageLoading: a page's first load. The navy band with the page's name
//   and, where they're fixed, its tabs; placeholders shaped like the
//   figures and panels to come. Nothing shows for the first quarter of a
//   second (most loads are done by then), and after 8 seconds it says the
//   connection seems slow and offers to try again.
// - LoadingRows: the same placeholders inside a panel that loads on its own.
// - Refreshing: content being reloaded (another period, another truck)
//   stays on screen, faded and out of reach, while PageBand's `busy` line
//   runs along the top of the band.
//
// Placeholders shine gently; with reduced motion asked for, they stay still.

const SLOW_MS = 8000;

// Placeholder bar widths, so rows don't all look the same.
const WIDTHS = [72, 54, 64, 46, 58, 68];

export type LoadingBody = "list" | "split" | "dashboard" | "report";

function Bar({ w, h = 12, className = "" }: { w: string | number; h?: number; className?: string }) {
  return <span className={"sk " + className} style={{ width: typeof w === "number" ? `${w}%` : w, height: h }} />;
}

export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="sk-rows sk-later" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="sk-row">
          <div className="sk-stack">
            <Bar w="28%" h={12} />
            <Bar w={WIDTHS[i % WIDTHS.length]} h={10} />
          </div>
          <Bar w="84px" h={14} className="sk-pill" />
        </div>
      ))}
    </div>
  );
}

function PanelSkeleton({ rows = 4, head = "40%" }: { rows?: number; head?: string }) {
  return (
    <section className="panel" aria-hidden="true">
      <div className="panel-head"><Bar w={head} h={14} /></div>
      <LoadingRows rows={rows} />
    </section>
  );
}

// True once `ms` have passed since the component appeared.
function useAfter(ms: number) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDone(true), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return done;
}

export function PageLoading({
  kicker,
  figs = 4,
  tabs,
  tab = 0,
  body = "list",
}: {
  kicker: string;
  figs?: number;
  // The band's tabs, when they're fixed, and which one is open.
  tabs?: string[];
  tab?: number;
  body?: LoadingBody;
}) {
  const slow = useAfter(SLOW_MS);
  let panels: ReactNode;
  if (body === "split") {
    panels = (
      <div className="sk-split">
        <PanelSkeleton rows={6} />
        <PanelSkeleton rows={3} head="30%" />
      </div>
    );
  } else if (body === "dashboard") {
    panels = (
      <div className="sk-split even">
        <PanelSkeleton rows={4} />
        <PanelSkeleton rows={4} head="34%" />
        <PanelSkeleton rows={3} head="28%" />
        <PanelSkeleton rows={3} head="44%" />
      </div>
    );
  } else if (body === "report") {
    panels = (
      <>
        <section className="panel" aria-hidden="true">
          <div className="panel-head"><Bar w="18%" h={14} /></div>
          <div className="sk-lines">
            {[86, 74, 80].map((w, i) => <Bar key={i} w={w} h={12} />)}
          </div>
        </section>
        <div className="sk-split even">
          <PanelSkeleton rows={5} head="36%" />
          <PanelSkeleton rows={5} head="44%" />
        </div>
      </>
    );
  } else {
    panels = <PanelSkeleton rows={6} />;
  }

  return (
    <div className="page-loading" aria-busy="true">
      <span className="sr-only" role="status">Loading {kicker}…</span>
      <section className="ops-band sk-band" aria-hidden="true">
        <div className="ops-band-top">
          <div className="ops-head">
            <div className="ops-kicker">{kicker}</div>
            <div className="ops-title"><Bar w="300px" h={26} /></div>
            <div className="ops-sub"><Bar w="200px" h={12} /></div>
          </div>
        </div>
        {figs > 0 ? (
          <div className={"ops-figs" + (figs > 4 ? " many" : "")} style={{ "--figs": figs } as CSSProperties}>
            {Array.from({ length: figs }, (_, i) => (
              <div key={i} className="ops-fig">
                <span className="k"><Bar w="46%" h={9} /></span>
                <span className="v"><Bar w="62%" h={22} /></span>
                <span className="n"><Bar w="74%" h={10} /></span>
              </div>
            ))}
          </div>
        ) : null}
        {tabs?.length ? (
          <div className="ops-tabs">
            {tabs.map((t, i) => <button key={t} type="button" tabIndex={-1} className={"ops-tab" + (i === tab ? " on" : "")}>{t}</button>)}
          </div>
        ) : null}
      </section>
      {slow ? (
        <div className="panel load-slow" role="status">
          <p><strong>Still loading.</strong> The connection seems slow. Nothing is lost; the page fills in as soon as the data arrives.</p>
          <button type="button" className="primary" onClick={() => window.location.reload()}>Try again</button>
        </div>
      ) : null}
      <div className="sk-body">{panels}</div>
    </div>
  );
}

// Content being reloaded stays visible, faded, and can't be clicked or
// typed into until the new answer is in: an action on it would act on
// what's being replaced.
export function Refreshing({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <div className={"refresh-wrap" + (busy ? " refreshing" : "")} aria-busy={busy} inert={busy}>
      {children}
    </div>
  );
}
