"use client";

import { useEffect, useState } from "react";
import { prepareFile } from "@/lib/imagePrep";
import type { TripDocument } from "@/lib/types";

// "When?" beside a step on the Board: now (the default), or earlier, for a
// call-in that comes late. The time is in the browser's clock; the server
// checks it against the trip's other times before logging anything.

export type When = { at: string; timeZone: string } | null;

const pad2 = (n: number) => String(n).padStart(2, "0");
function localInput(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function useWhen() {
  const [earlier, setEarlier] = useState(false);
  const [value, setValue] = useState("");
  const [max, setMax] = useState("");
  const pick = (on: boolean) => {
    setEarlier(on);
    if (on) {
      const now = Date.now();
      setMax(localInput(now));
      if (!value) setValue(localInput(now - 60 * 60 * 1000));
    }
  };
  const invalid = earlier && (!value || isNaN(Date.parse(value)));
  const when: When = earlier && !invalid
    ? { at: new Date(value).toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
    : null;
  const reset = () => { setEarlier(false); setValue(""); };
  return { earlier, pick, value, setValue, max, invalid, when, reset };
}

export function WhenPicker({ w, id, disabled }: { w: ReturnType<typeof useWhen>; id: string; disabled?: boolean }) {
  return (
    <div className="when">
      <span className="when-k" id={`${id}-k`}>When?</span>
      <div className="when-seg" role="group" aria-labelledby={`${id}-k`}>
        <button type="button" aria-pressed={!w.earlier} className={!w.earlier ? "on" : undefined} onClick={() => w.pick(false)} disabled={disabled}>Now</button>
        <button type="button" aria-pressed={w.earlier} className={w.earlier ? "on" : undefined} onClick={() => w.pick(true)} disabled={disabled}>Earlier</button>
      </div>
      {w.earlier ? (
        <>
          <label className="sr-only" htmlFor={id}>When it happened</label>
          <input
            id={id}
            type="datetime-local"
            value={w.value}
            max={w.max}
            onChange={(e) => w.setValue(e.target.value)}
            disabled={disabled}
            aria-invalid={w.invalid || undefined}
          />
        </>
      ) : null}
    </div>
  );
}

// The trip's POD document, read when the panel needs it: whether a file is
// already on it (then it only needs marking received).
export function usePodDocument(tripId: string, on: boolean) {
  const [state, setState] = useState<{ key: string; doc: TripDocument | null } | "error" | null>(null);
  const [version, setVersion] = useState(0);
  const key = `${tripId}|${version}`;
  useEffect(() => {
    if (!on) return;
    let current = true;
    fetch(`/api/trips/${tripId}/detail`)
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((body) => {
        if (!current) return;
        const doc = ((body.documents ?? []) as TripDocument[]).find((d) => d.doc_type === "pod") ?? null;
        setState({ key, doc });
      })
      .catch(() => { if (current) setState("error"); });
    return () => { current = false; };
  }, [key, on, tripId]);
  const loading = on && (state === null || (state !== "error" && state.key !== key));
  return {
    loading,
    error: state === "error",
    doc: state && state !== "error" ? state.doc : null,
    reload: () => setVersion((v) => v + 1),
  };
}

// Puts the signed POD on the trip: the file (if there isn't one yet), then
// marks it received -- the same three steps as the Cost docket's
// Documents tab, in one go.
export async function addPod(tripId: string, file: File | null, docId: string | null, when: When): Promise<{ warning: string | null }> {
  let id = docId;
  if (file) {
    const ready = await prepareFile(file);
    const form = new FormData();
    form.append("file", ready);
    form.append("tripId", tripId);
    const up = await fetch("/api/storage/upload", { method: "POST", body: form });
    if (!up.ok) throw new Error((await up.json().catch(() => ({}))).error || "The upload failed.");
    const { path } = await up.json();
    const saved = await fetch("/api/trip-documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tripId, docType: "pod", storagePath: path, docNumber: null }),
    });
    if (!saved.ok) throw new Error((await saved.json().catch(() => ({}))).error || "The POD couldn't be saved.");
    if (!id) {
      const detail = await fetch(`/api/trips/${tripId}/detail`).then((r) => (r.ok ? r.json() : null));
      id = ((detail?.documents ?? []) as TripDocument[]).find((d) => d.doc_type === "pod")?.id ?? null;
    }
  }
  if (!id) throw new Error("The POD file isn't on the trip yet.");
  const res = await fetch(`/api/trip-documents/${id}/mark-pod`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tripId, ...(when ?? {}) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "The POD couldn't be marked received.");
  return { warning: body.warning ?? null };
}
