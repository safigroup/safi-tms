"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { prepareFile } from "@/lib/imagePrep";

// A photo or PDF picked (or taken with the camera on a phone), prepared for
// upload, with a preview and a way to clear it: a cost's receipt, a trip's
// document.
export function CaptureField({
  file,
  onChange,
  idleText,
}: {
  file: File | null;
  onChange: (f: File | null) => void;
  idleText: string;
}) {
  const [preparing, setPreparing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const raw = e.target.files?.[0];
    if (!raw) return;
    setPreparing(true);
    const ready = await prepareFile(raw);
    setPreparing(false);
    onChange(ready);
  }

  return (
    <div className={"capture" + (file ? " has" : "")}>
      <input ref={inputRef} type="file" accept="image/*,application/pdf" capture="environment" onChange={handleFile} style={{ display: "none" }} />
      <button className="btn" type="button" onClick={() => inputRef.current?.click()}>Attach</button>
      {file && file.type.startsWith("image/") ? (
        // eslint-disable-next-line @next/next/no-img-element -- ephemeral local object URL preview, not worth next/image's remote-optimization machinery
        <img className="thumb" src={URL.createObjectURL(file)} alt="" />
      ) : null}
      <span className="state">
        {preparing ? "Preparing…" : file ? <><b>{file.name}</b> · {(file.size / 1024).toFixed(0)} KB</> : idleText}
      </span>
      {file ? <button className="clear" type="button" onClick={() => onChange(null)}>✕</button> : null}
    </div>
  );
}
