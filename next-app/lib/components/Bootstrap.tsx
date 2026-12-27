"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { BootstrapPayload } from "@/lib/types";

// The company's working data (/api/bootstrap: trips, what can be invoiced,
// invoices, rates, customers, routes, trucks, drivers...) loaded once for
// the signed-in app and shared by every page and the sidebar, instead of
// each fetching it again on arrival.
//
// - A page opened shows what's already loaded at once. If that's more than
//   a few seconds old it looks again in the background, and a thin line
//   along the top of the window says so; the page updates when the answer
//   lands.
// - A save anywhere calls refresh(), which updates every page and the
//   sidebar's counts together.
// - Coming back to the tab after a minute or more looks again too.
// - Two asks at the same moment share one request.
//
// Kept in memory only: nothing is stored in the browser, and signing out or
// switching company (a full page load) starts it afresh.

// Opened within this long of the last load, a page uses it as it is.
const FRESH_MS = 15_000;
// Back to the tab after this long: look again.
const AWAY_MS = 60_000;

type State = {
  data: BootstrapPayload | null;
  // When `data` arrived (ms since 1970); null before the first answer.
  loadedAt: number | null;
  // Why the last look failed, if it did. `data` keeps the last good answer.
  error: string | null;
  loading: boolean;
};

type Shared = State & {
  // Look again now; resolves with the new data, or null if it failed.
  refresh: () => Promise<BootstrapPayload | null>;
  // Look again if what's loaded is older than `maxAge` ms.
  revalidate: (maxAge: number) => void;
};

const Context = createContext<Shared | null>(null);

export function BootstrapProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<State>({ data: null, loadedAt: null, error: null, loading: false });
  const inflight = useRef<Promise<BootstrapPayload | null> | null>(null);
  // A refresh asked for while one is on its way: that request may have left
  // before the save that asked, so another follows it (one, however many ask).
  const queued = useRef<Promise<BootstrapPayload | null> | null>(null);
  const loadedAt = useRef<number | null>(null);

  const fetchOnce = useCallback((): Promise<BootstrapPayload | null> => {
    setState((s) => ({ ...s, loading: true }));
    const request = (async (): Promise<BootstrapPayload | null> => {
      try {
        const res = await fetch("/api/bootstrap", { cache: "no-store" });
        if (res.status === 401) {
          router.push("/login");
          return null;
        }
        if (!res.ok) {
          setState((s) => ({ ...s, loading: false, error: "Couldn't load — try refreshing." }));
          return null;
        }
        const payload: BootstrapPayload = await res.json();
        const now = Date.now();
        loadedAt.current = now;
        setState({ data: payload, loadedAt: now, error: null, loading: false });
        return payload;
      } catch {
        setState((s) => ({ ...s, loading: false, error: "Couldn't load. Check the connection and try again." }));
        return null;
      } finally {
        inflight.current = null;
      }
    })();
    inflight.current = request;
    return request;
  }, [router]);

  const refresh = useCallback((): Promise<BootstrapPayload | null> => {
    if (inflight.current) {
      if (!queued.current) {
        queued.current = inflight.current.then(() => {
          queued.current = null;
          return fetchOnce();
        });
      }
      return queued.current;
    }
    return fetchOnce();
  }, [fetchOnce]);

  const revalidate = useCallback((maxAge: number) => {
    if (inflight.current) return;
    if (loadedAt.current === null || Date.now() - loadedAt.current > maxAge) void refresh();
  }, [refresh]);

  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") revalidate(AWAY_MS);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [revalidate]);

  const shared = useMemo(() => ({ ...state, refresh, revalidate }), [state, refresh, revalidate]);
  return (
    <Context.Provider value={shared}>
      {state.loading && state.data ? <div className="sync-bar" aria-hidden="true" /> : null}
      {children}
    </Context.Provider>
  );
}

// The shared data for a page or the sidebar. Opening it looks again when
// what's loaded is older than FRESH_MS.
export function useBootstrap(): Shared {
  const shared = useContext(Context);
  if (!shared) throw new Error("useBootstrap needs <BootstrapProvider> (app/(app)/layout.tsx)");
  const { revalidate } = shared;
  useEffect(() => {
    revalidate(FRESH_MS);
  }, [revalidate]);
  return shared;
}

// What to tell the reader about the data, if anything: the last look
// failed, or parts of the answer couldn't be read.
export function bootstrapProblem(b: Pick<State, "data" | "error">): string | null {
  if (b.error) return b.error;
  const missing = b.data?.fetchErrors ?? [];
  return missing.length ? `Couldn't load ${missing.join(", ")}.` : null;
}
