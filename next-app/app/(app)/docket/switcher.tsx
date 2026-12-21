"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { BoardTrip } from "@/lib/types";

// The Cost docket's trip switcher: the open trip, and a search over every
// trip that isn't closed -- by number, customer, route, truck or driver --
// grouped as on the road, delivered, invoiced. A combobox: type to narrow,
// arrows to move, Enter to open, Esc to close.

const GROUPS: { key: string; label: string; statuses: string[] }[] = [
  { key: "road", label: "On the road", statuses: ["draft", "allocated", "loading", "in_transit", "at_border"] },
  { key: "delivered", label: "Delivered", statuses: ["delivered", "pod_received"] },
  { key: "invoiced", label: "Invoiced", statuses: ["invoiced"] },
];

const haystack = (t: BoardTrip) =>
  [t.trip_no, t.customer, t.route, t.origin, t.destination, t.fleet_no, t.horse_reg, t.driver].filter(Boolean).join(" ").toLowerCase();

export function TripSwitcher({ trips, current, onPick }: { trips: BoardTrip[]; current: BoardTrip | null; onPick: (tripId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  // Matches, in group order, newest trip first within each group.
  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (t: BoardTrip) => !words.length || words.every((w) => haystack(t).includes(w));
    return GROUPS.map((g) => ({
      ...g,
      trips: trips.filter((t) => g.statuses.includes(t.status) && hit(t)).sort((a, b) => b.trip_no.localeCompare(a.trip_no)),
    })).filter((g) => g.trips.length);
  }, [trips, query]);
  const flat = groups.flatMap((g) => g.trips);

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  function pick(t: BoardTrip) {
    setOpen(false);
    setQuery("");
    if (t.trip_id !== current?.trip_id) onPick(t.trip_id);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(flat.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (flat[active]) pick(flat[active]); }
    else if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
  }

  // Keep the highlighted trip in view as the arrows move it.
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, listId]);

  let n = -1;
  return (
    <div className="dk-switch" ref={wrap}>
      <button type="button" className="dk-switch-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => { setOpen((o) => !o); setActive(0); }}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <span className="dk-switch-now">
          {current ? <><b>{current.trip_no}</b> · {current.customer} · {current.origin} → {current.destination}</> : "Pick a trip"}
        </span>
        <span className="dk-switch-hint">Switch trip</span>
      </button>
      {open ? (
        <div className="dk-switch-pop">
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label="Find a trip by number, customer, route, truck or driver"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={flat.length ? `${listId}-${active}` : undefined}
            aria-autocomplete="list"
            placeholder="Trip number, customer, route, truck or driver"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            onKeyDown={onKey}
          />
          <ul id={listId} role="listbox" aria-label="Trips" className="dk-switch-list">
            {groups.length ? groups.map((g) => (
              <li key={g.key} role="presentation">
                <div className="dk-switch-group" aria-hidden="true">{g.label} · {g.trips.length}</div>
                <ul role="group" aria-label={g.label}>
                  {g.trips.map((t) => {
                    n += 1;
                    const i = n;
                    return (
                      <li
                        key={t.trip_id}
                        id={`${listId}-${i}`}
                        role="option"
                        aria-selected={i === active}
                        className={"dk-switch-opt" + (i === active ? " on" : "") + (t.trip_id === current?.trip_id ? " now" : "")}
                        onMouseEnter={() => setActive(i)}
                        onMouseDown={(e) => { e.preventDefault(); pick(t); }}
                      >
                        <b>{t.trip_no}</b>
                        <span>{t.customer}</span>
                        <span className="dk-switch-sub">{t.origin} → {t.destination}{t.fleet_no ? ` · ${t.fleet_no}` : ""}{t.driver ? ` · ${t.driver}` : ""}</span>
                      </li>
                    );
                  })}
                </ul>
              </li>
            )) : <li className="dk-switch-none" role="presentation">No trip matches “{query}”.</li>}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
