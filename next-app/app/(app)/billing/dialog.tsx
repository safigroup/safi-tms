"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

// Billing's pop-ups (raise, an invoice, a customer's statement): a native
// <dialog>, so it traps focus and Esc or a click outside closes it -- the
// same pattern as Admin's (app/(app)/admin/records.tsx RecordDialog), wide
// enough for the invoice beside its controls, a full screen on a phone.
export function BillDialog({
  kicker,
  title,
  sub,
  busy = false,
  onClose,
  foot,
  children,
}: {
  kicker: string;
  title: ReactNode;
  sub?: ReactNode;
  // While something is saving, closing waits.
  busy?: boolean;
  onClose: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    return () => { if (d.open) d.close(); };
  }, []);

  function requestClose() {
    if (!busy) onClose();
  }

  return (
    <dialog
      ref={ref}
      className="rec-dialog bl-dialog"
      aria-labelledby={titleId}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); requestClose(); } }}
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      // The browser closed it some other way: tell the page. (Not when it's
      // open again by now -- closing it on unmount queues this event, and in
      // development React mounts it twice.)
      onClose={() => { if (!ref.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
    >
      <div className="rec-form">
        <div className="rec-head">
          <div style={{ minWidth: 0 }}>
            <div className="rec-kicker">{kicker}</div>
            <h2 id={titleId} className="rec-title">{title}</h2>
            {sub ? <div className="bl-dsub">{sub}</div> : null}
          </div>
          <button type="button" className="rec-close" aria-label="Close" onClick={requestClose}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="bl-dbody">{children}</div>
        {foot ? <div className="rec-foot">{foot}</div> : null}
      </div>
    </dialog>
  );
}
