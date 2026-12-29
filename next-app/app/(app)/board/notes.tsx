"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { waitLabel } from "@/lib/format";

// A trip's notes on the Board: short updates ("Queue at Kasumbalesa,
// papers with the agent") with who wrote them and when, newest first.

type Note = { id: string; body: string; at: string; by: string | null; canRemove: boolean; shared: boolean };

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// "2h ago", "3d ago": how long since a note, for the list and the panel.
export const ago = (iso: string, now: number) => {
  const label = waitLabel(iso, now);
  return label === "under 1h" ? "just now" : `${label} ago`;
};

export function TripNotes({
  tripId,
  focus,
  onChanged,
}: {
  tripId: string;
  // Put the cursor in the box when the tab opens (from "Add note").
  focus: boolean;
  onChanged: () => Promise<void>;
}) {
  const [state, setState] = useState<{ notes: Note[]; canWrite: boolean } | "loading" | "error">("loading");
  const [version, setVersion] = useState(0);
  const [text, setText] = useState("");
  // Show it on the trip's tracking link too.
  const [share, setShare] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let current = true;
    fetch(`/api/trips/${tripId}/notes`)
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((body) => { if (current) setState({ notes: body.notes ?? [], canWrite: !!body.canWrite }); })
      .catch(() => { if (current) setState("error"); });
    return () => { current = false; };
  }, [tripId, version]);

  const ready = typeof state === "object";
  useEffect(() => {
    if (focus && ready) box.current?.focus();
  }, [focus, ready]);

  async function add() {
    const body = text.trim();
    if (!body) return setError("Write the note first.");
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/trips/${tripId}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body, shared: share }),
    });
    const out = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return setError(out.error || res.statusText);
    setText("");
    setShare(false);
    toast.success(share ? "Note added and shared with the customer" : "Note added");
    setVersion((v) => v + 1);
    await onChanged();
  }

  async function setShared(id: string, shared: boolean) {
    const res = await fetch(`/api/trip-notes/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shared }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error || "Couldn't change it.");
    toast.success(shared ? "Shared with the customer" : "No longer shared");
    setVersion((v) => v + 1);
  }

  async function remove(id: string) {
    const res = await fetch(`/api/trip-notes/${id}`, { method: "DELETE" });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error || "Couldn't remove it.");
    toast.success("Note removed");
    setVersion((v) => v + 1);
    await onChanged();
  }

  if (state === "loading") return <div className="d-sec"><div className="d-hint">Loading notes…</div></div>;
  if (state === "error") return <div className="d-sec"><div className="d-hint">Couldn&apos;t load the notes.</div></div>;

  return (
    <div className="d-sec tn">
      {state.canWrite ? (
        <div className="tn-add">
          <label htmlFor={`tn-${tripId}`} className="sr-only">New note</label>
          <textarea
            id={`tn-${tripId}`}
            ref={box}
            rows={3}
            maxLength={1000}
            placeholder="What's happening with this trip? e.g. Queue at Kasumbalesa, papers with the agent."
            value={text}
            onChange={(e) => { setText(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void add(); } }}
            disabled={saving}
          />
          {error ? <div className="field-err">{error}</div> : null}
          <div className="tn-add-row">
            <label className="tn-share">
              <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} disabled={saving} />
              Share with the customer
            </label>
            <span className="d-hint">{text.length > 900 ? `${1000 - text.length} characters left` : share ? "Shown on the trip's tracking link." : "Only your company sees it."}</span>
            <button type="button" className="act" onClick={add} disabled={saving || !text.trim()}>{saving ? "Adding…" : "Add note"}</button>
          </div>
        </div>
      ) : null}
      {state.notes.length ? (
        <ol className="tn-list">
          {state.notes.map((n) => (
            <li key={n.id}>
              <div className="tn-meta">
                <time dateTime={n.at}>{when(n.at)}</time>
                {n.by ? <span> · {n.by}</span> : null}
                {n.shared ? <span className="pill good tn-pill">Shared</span> : null}
                {n.canRemove ? (
                  <span className="tn-acts">
                    <button type="button" className="tn-link" onClick={() => setShared(n.id, !n.shared)}>{n.shared ? "Stop sharing" : "Share with the customer"}</button>
                    <button type="button" className="tn-x" onClick={() => remove(n.id)} aria-label={`Remove the note from ${when(n.at)}`}>Remove</button>
                  </span>
                ) : null}
              </div>
              <p className="tn-body">{n.body}</p>
            </li>
          ))}
        </ol>
      ) : (
        <div className="d-hint">No notes yet.</div>
      )}
    </div>
  );
}
