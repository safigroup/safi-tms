"use client";

import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { num, today } from "@/lib/format";
import { LoadingRows, PageLoading } from "@/lib/components/Loading";
import { PageBand } from "@/lib/components/PageBand";
import type { FxRate } from "@/lib/types";
import { DefaultSchedulePanel, RECORDS, RecordDialog, RecordsList, isRecordKind, recordsOf } from "./records";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { Letterhead, docColorVars, useCompany } from "@/lib/components/Company";
import { BRAND_SWATCHES, COMPANY_MAX, DEFAULT_BRAND_COLOR, HEX_COLOR, LOGO_MAX_CHARS, footerLine, splitLines, type CompanyDetails, type CompanyField } from "@/lib/company";
import { dayLabel } from "@/lib/reports/periods";
import { FX_FEED, REFRESH_AFTER_DAYS, agoLabel, andList, fxStatus, runWindow, shortDay } from "@/lib/fx/schedule";

// Mirrors lib/auth/permissions.ts -- UI convenience only (hides actions a
// role can't use), the route handlers are the real check.
const CAN_EDIT_FLEET = ["owner", "admin", "ops"];
const CAN_EDIT_COMMERCIAL = ["owner", "admin", "finance"];
const CAN_MANAGE_TEAM = ["owner", "admin"];

const VIEWS = ["fx", "company", "team", "customers", "trucks", "drivers", "routes", "rate_cards", "payment_schedule", "api_keys"] as const;
type ViewKey = (typeof VIEWS)[number];
const VIEW_LABELS: Record<ViewKey, string> = {
  fx: "Exchange rates", company: "Company", team: "Team", customers: "Customers", trucks: "Trucks", drivers: "Drivers", routes: "Routes", rate_cards: "Rate cards",
  payment_schedule: "Payment schedule", api_keys: "API keys",
};

// The line under each section's name in the band.
const VIEW_SUB: Record<ViewKey, string> = {
  fx: "What each currency is worth in dollars. Every cost converts at the rate in force on its date.",
  company: "Your company as customers see it: the details at the top of every invoice, report and statement.",
  team: "Who can sign in, and what each person can do.",
  customers: "Who you haul for: tax IDs, contacts and payment terms.",
  trucks: "Your fleet, truck by truck.",
  drivers: "Who drives, and how to reach them.",
  routes: "Where you run, the borders on the way, and each route's cost template.",
  rate_cards: "What each customer pays on each route.",
  payment_schedule: "How invoices are split for customers without a schedule of their own.",
  api_keys: "Keys that let an agent use the Estimator through the read-only API.",
};

type TeamMember = { userId: string; email: string; role: string; createdAt: string };
type ApiKey = { id: string; name: string; key_prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null };

export default function AdminPage() {
  const router = useRouter();
  // The company's data, shared with every page (lib/components/Bootstrap.tsx);
  // load() looks again, after a save.
  const boot = useBootstrap();
  const { data } = boot;
  const loadError = bootstrapProblem(boot);
  const load = async () => { await boot.refresh(); };
  const [view, setView] = useState<ViewKey>("fx");
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [viewerRole, setViewerRole] = useState<string | null>(null);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [apiKeys, setApiKeys] = useState<ApiKey[] | null>(null);
  // What's being typed in Admin -> Company, for the preview beside it.
  const [companyDraft, setCompanyDraft] = useState<CompanyDetails | null>(null);

  // New exchange rates: this page's list and the sidebar's late-rates
  // badge and banner share the data, so one look updates both.
  async function ratesChanged() {
    await load();
  }

  async function loadTeam() {
    const res = await fetch("/api/admin/users");
    if (!res.ok) {
      setTeamError("Couldn't load the team list — try refreshing.");
      return;
    }
    const body = await res.json();
    setTeam(body.members);
    setViewerRole(body.viewerRole);
  }

  async function loadApiKeys() {
    const res = await fetch("/api/admin/api-keys");
    if (res.ok) setApiKeys((await res.json()).keys);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- standard fetch-on-mount
    loadTeam();
    loadApiKeys();
  }, []);

  if (!data) return <PageLoading kicker="Admin" figs={0} body="split" />;

  const canEditView = (v: ViewKey): boolean => {
    if (v === "team" || v === "api_keys" || v === "company") return false;
    const permission = isRecordKind(v) ? RECORDS[v].permission : "commercial";
    return (permission === "fleet" ? CAN_EDIT_FLEET : CAN_EDIT_COMMERCIAL).includes(data.role);
  };
  const canManageKeys = CAN_MANAGE_TEAM.includes(data.role);
  const canEdit = canEditView(view);

  return (
    <>
      {loadError ? <div className="note bad">{loadError}</div> : null}
      <PageBand
        kicker="Admin"
        title={VIEW_LABELS[view]}
        sub={VIEW_SUB[view]}
        actions={
          view !== "fx" && view !== "team" && view !== "payment_schedule" && view !== "api_keys" && canEdit ? (
            <button type="button" className="ops-cta" onClick={() => { setSelected(null); setCreating(true); }}>+ New</button>
          ) : view === "team" ? (
            <button type="button" className="ops-cta" onClick={() => { setSelected(null); setCreating(true); }}>+ Invite</button>
          ) : view === "api_keys" && canManageKeys ? (
            <button type="button" className="ops-cta" onClick={() => setCreating(true)}>+ New key</button>
          ) : null
        }
        tabs={VIEWS.filter((v) => (v !== "team" && v !== "api_keys" && v !== "company") || canManageKeys).map((v) => ({
          key: v,
          label: VIEW_LABELS[v],
          count: v === "payment_schedule" || v === "company"
            ? undefined
            : v === "api_keys"
              ? apiKeys?.length ? apiKeys.filter((k) => !k.revoked_at).length : undefined
              : v === "fx" ? data.fx.length : v === "team" ? team?.length ?? 0 : isRecordKind(v) ? recordsOf(v, data).length : undefined,
        }))}
        tab={view}
        onTab={(v) => { setView(v as ViewKey); setSelected(null); setCreating(false); setCompanyDraft(null); }}
      />
      {isRecordKind(view) ? (
        <>
          <RecordsList key={view} kind={view} data={data} canEdit={canEdit} onOpen={(id) => { setSelected(id); setCreating(false); }} />
          {selected || creating ? (
            <RecordDialog
              key={view + ":" + (selected ?? "new")}
              kind={view}
              id={selected}
              data={data}
              canEdit={canEdit}
              onClose={() => { setSelected(null); setCreating(false); }}
              onSaved={load}
            />
          ) : null}
        </>
      ) : view === "payment_schedule" ? (
        <DefaultSchedulePanel data={data} canEdit={canEdit} onSaved={load} />
      ) : (
      <div className="grid">
        <div className="panel">
          <div className="panel-head">
            <h2>{VIEW_LABELS[view]}</h2>
          </div>
          {view === "fx" ? (
            <>
              <FxStatusPanel fx={data.fx} canEdit={canEdit} onRefreshed={ratesChanged} />
              <FxList fx={data.fx} />
            </>
          ) : view === "company" ? (
            <CompanyPreview draft={companyDraft} />
          ) : view === "team" ? (
            teamError ? (
              <div className="panel-body"><div className="note bad">{teamError}</div></div>
            ) : team ? (
              <TeamList members={team} selected={selected} onSelect={(id) => { setSelected(id); setCreating(false); }} />
            ) : (
              <LoadingRows rows={4} />
            )
          ) : view === "api_keys" ? (
            apiKeys ? (
              <ApiKeyList keys={apiKeys} canManage={canManageKeys} onRevoked={loadApiKeys} />
            ) : (
              <LoadingRows rows={3} />
            )
          ) : null}
        </div>
        <div className="panel">
          <div className="panel-head"><h2>{view === "fx" ? "Add a rate" : view === "company" ? "Details" : view === "team" ? (creating ? "Invite" : "Team member") : "New key"}</h2></div>
          <div className="panel-body">
            {view === "fx" ? (
              canEdit ? <FxForm onSaved={ratesChanged} /> : <div className="empty">You have read-only access to exchange rates.</div>
            ) : view === "company" ? (
              <CompanyForm onDraft={setCompanyDraft} onSaved={() => router.refresh()} />
            ) : view === "api_keys" ? (
              canManageKeys ? (
                creating ? (
                  <NewApiKeyForm onCreated={async () => { setCreating(false); await loadApiKeys(); }} onCancel={() => setCreating(false)} />
                ) : (
                  <div className="empty">Lets an agent call the Estimator via the read-only /api/agent/* endpoints. Create a key on the left.</div>
                )
              ) : (
                <div className="empty">You have read-only access to API keys.</div>
              )
            ) : view === "team" ? (
              creating ? (
                <InviteForm
                  viewerRole={viewerRole}
                  onInvited={async () => { await loadTeam(); }}
                  onCancel={() => setCreating(false)}
                />
              ) : team && selected ? (
                (() => {
                  const member = team.find((m) => m.userId === selected)!;
                  const isSelf = member.userId === data.userId;
                  const canReset =
                    isSelf ||
                    viewerRole === "owner" ||
                    (viewerRole === "admin" && member.role !== "owner" && member.role !== "admin");
                  return <TeamDetail key={selected} member={member} canReset={canReset} />;
                })()
              ) : (
                <div className="empty">Pick a team member.</div>
              )
            ) : null}
          </div>
        </div>
      </div>
      )}
    </>
  );
}

const ROLE_PILL: Record<string, string> = { owner: "violet", admin: "violet", ops: "grey", finance: "grey", viewer: "grey" };

function TeamList({
  members,
  selected,
  onSelect,
}: {
  members: TeamMember[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <ul className="list">
      {members.length ? members.map((m) => (
        <li key={m.userId} className={"tap" + (selected === m.userId ? " sel" : "")} onClick={() => onSelect(m.userId)}>
          <div>
            <div className="r-title">{m.email}</div>
            <div className="r-mono">member since {m.createdAt.slice(0, 10)}</div>
            <div className="r-tags"><span className={"pill " + (ROLE_PILL[m.role] || "grey")}>{m.role}</span></div>
          </div>
        </li>
      )) : <li className="empty">No team members yet.</li>}
    </ul>
  );
}

const ALL_ROLES = ["owner", "admin", "ops", "finance", "viewer"];

function InviteForm({
  viewerRole,
  onInvited,
  onCancel,
}: {
  viewerRole: string | null;
  onInvited: () => Promise<void>;
  onCancel: () => void;
}) {
  const grantable = viewerRole === "owner" ? ALL_ROLES : ["ops", "finance", "viewer"];
  const [email, setEmail] = useState("");
  const [role, setRole] = useState(grantable[0]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim()) return setError("Enter an email address.");
    setSaving(true);
    setError(null);
    const res = await fetch("/api/admin/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim(), role }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setError(body.error || res.statusText);
    }
    const body = await res.json();
    toast.success("Invite created");
    setInviteUrl(body.inviteUrl);
    await onInvited();
  }

  async function copyLink() {
    if (!inviteUrl) return;
    await navigator.clipboard.writeText(inviteUrl);
    toast.success("Copied");
  }

  if (inviteUrl) {
    return (
      <div className="d-sec" style={{ borderBottom: "none", paddingTop: 0 }}>
        <div className="note good">Invite created for {email} — share this link with them directly. It won&apos;t be shown again.</div>
        <div style={{ display: "flex", gap: 8 }}>
          <input type="text" readOnly value={inviteUrl} style={{ fontFamily: "var(--mono)" }} />
          <button className="act" type="button" onClick={copyLink}>Copy</button>
        </div>
        <button className="ghost" type="button" onClick={onCancel}>Done</button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit}>
      {error ? <div className="note bad">{error}</div> : null}
      <div className="field">
        <label htmlFor="iEmail">Email</label>
        <input id="iEmail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="iRole">Role</label>
        <select id="iRole" value={role} onChange={(e) => setRole(e.target.value)}>
          {grantable.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>
      <button className="primary" type="submit" disabled={saving}>{saving ? "Creating…" : "Create invite"}</button>
      <button className="ghost" type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function ApiKeyList({
  keys,
  canManage,
  onRevoked,
}: {
  keys: ApiKey[];
  canManage: boolean;
  onRevoked: () => Promise<void>;
}) {
  async function handleRevoke(id: string) {
    if (!confirm("Revoke this key? Any agent using it will stop working immediately.")) return;
    const res = await fetch(`/api/admin/api-keys/${id}`, { method: "DELETE" });
    if (res.ok) {
      toast.success("Key revoked");
      await onRevoked();
    }
  }

  return (
    <ul className="list">
      {keys.length ? keys.map((k) => (
        <li key={k.id}>
          <div>
            <div className="r-title">{k.name}</div>
            <div className="r-mono">{k.key_prefix}… · created {k.created_at.slice(0, 10)}</div>
            <div className="r-tags">
              {k.revoked_at ? (
                <span className="pill grey">revoked {k.revoked_at.slice(0, 10)}</span>
              ) : (
                <span className="pill good">active{k.last_used_at ? ` · last used ${k.last_used_at.slice(0, 10)}` : " · never used"}</span>
              )}
            </div>
          </div>
          {canManage && !k.revoked_at ? <button className="x" onClick={() => handleRevoke(k.id)}>✕</button> : null}
        </li>
      )) : <li className="empty">No API keys yet.</li>}
    </ul>
  );
}

function NewApiKeyForm({
  onCreated,
  onCancel,
}: {
  onCreated: () => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rawKey, setRawKey] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("Give the key a name so it's recognizable later.");
    setSaving(true);
    setError(null);
    const res = await fetch("/api/admin/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setError(body.error || res.statusText);
    }
    const body = await res.json();
    toast.success("Key created");
    setRawKey(body.key);
  }

  async function copyKey() {
    if (!rawKey) return;
    await navigator.clipboard.writeText(rawKey);
    toast.success("Copied");
  }

  async function finish() {
    await onCreated();
  }

  if (rawKey) {
    return (
      <div className="d-sec" style={{ borderBottom: "none", paddingTop: 0 }}>
        <div className="note good">Key created for {name} — copy it now. It won&apos;t be shown again.</div>
        <div style={{ display: "flex", gap: 8 }}>
          <input type="text" readOnly value={rawKey} style={{ fontFamily: "var(--mono)" }} />
          <button className="act" type="button" onClick={copyKey}>Copy</button>
        </div>
        <button className="ghost" type="button" onClick={finish}>Done</button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit}>
      {error ? <div className="note bad">{error}</div> : null}
      <div className="field">
        <label htmlFor="keyName">Name</label>
        <input id="keyName" type="text" placeholder="e.g. Ops agent" value={name} onChange={(e) => setName(e.target.value)} />
        <div className="hint">Lets you tell keys apart later — not shown to the agent.</div>
      </div>
      <button className="primary" type="submit" disabled={saving}>{saving ? "Creating…" : "Create key"}</button>
      <button className="ghost" type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function TeamDetail({ member, canReset }: { member: TeamMember; canReset: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState<string | null>(null);

  async function confirmReset() {
    setResetting(true);
    setError(null);
    const res = await fetch(`/api/admin/users/${member.userId}/reset-password`, { method: "POST" });
    setResetting(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setError(body.error || res.statusText);
      return;
    }
    const body = await res.json();
    setConfirming(false);
    setPassword(body.password);
  }

  async function copyPassword() {
    if (!password) return;
    await navigator.clipboard.writeText(password);
    toast.success("Copied");
  }

  return (
    <>
      <div className="d-sec" style={{ borderBottom: "none", paddingTop: 0 }}>
        <div className="d-kv"><span>Email</span><span>{member.email}</span></div>
        <div className="d-kv"><span>Role</span><span>{member.role}</span></div>
        <div className="d-kv"><span>Member since</span><span>{member.createdAt.slice(0, 10)}</span></div>
      </div>
      {canReset ? (
        <div className="d-sec">
          <h3>Reset password</h3>
          {error ? <div className="note bad">{error}</div> : null}
          {password ? (
            <>
              <div className="note good">New password generated — share it with {member.email} directly. It won&apos;t be shown again.</div>
              <div style={{ display: "flex", gap: 8 }}>
                <input type="text" readOnly value={password} style={{ fontFamily: "var(--mono)" }} />
                <button className="act" type="button" onClick={copyPassword}>Copy</button>
              </div>
            </>
          ) : confirming ? (
            <>
              <div className="d-hint" style={{ marginBottom: 10 }}>
                Reset password for {member.email}? The current password stops working immediately.
              </div>
              <div className="acts">
                <button className="act" style={{ borderColor: "var(--alert)", color: "var(--alert)" }} disabled={resetting} onClick={confirmReset}>
                  {resetting ? "Resetting…" : "Confirm reset"}
                </button>
                <button className="act" disabled={resetting} onClick={() => setConfirming(false)}>Never mind</button>
              </div>
            </>
          ) : (
            <button className="act" onClick={() => setConfirming(true)}>Reset password</button>
          )}
        </div>
      ) : null}
    </>
  );
}

// Admin -> Company: a printed invoice as it will come out -- the details
// and branding being edited, else the saved ones -- on white "paper" in
// either theme, using the print sheet's own styles (globals.css). The page
// footer, which prints in the page's margin, shows as a line at the bottom.
function CompanyPreview({ draft }: { draft: CompanyDetails | null }) {
  const saved = useCompany();
  const issued = dayLabel(today(useCompanyTimeZone()));
  const c = draft ?? saved;
  const bank = splitLines(c.bank_details);
  return (
    <div className="panel-body">
      <div className="lh-preview" style={docColorVars(c.brand_color)} aria-label="How a printed invoice looks">
        <div className="ih">
          <Letterhead company={c} />
          <div className="im">
            <div className="big">Invoice</div>
            INV-0001<br />Issued {issued}
          </div>
        </div>
        <div className="parties">
          <div>
            <h4>Invoice to</h4>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>Your customer</div>
            <div style={{ fontSize: 11.5, color: "#4A5260" }}>Lubumbashi, DR Congo</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <h4>Stage</h4>
            <div style={{ fontSize: 12.5 }}>On delivery</div>
          </div>
        </div>
        <section className="shipment">
          <h4>Shipment · TRIP-0001 <span className="ship-route">Dar es Salaam → Lubumbashi</span></h4>
          <dl>
            <div><dt>Truck</dt><dd>T 123 ABC (TRK-01)</dd></div>
            <div><dt>Trailer</dt><dd>T 456 DEF</dd></div>
            <div><dt>Driver</dt><dd>The trip&apos;s driver</dd></div>
            <div><dt>Delivered</dt><dd>{issued}</dd></div>
          </dl>
        </section>
        <table>
          <thead><tr><th>Description</th><th className="num">Amount</th></tr></thead>
          <tbody><tr><td>Freight, Dar es Salaam → Lubumbashi, 1 × 40 ft</td><td className="num">USD 4,200.00</td></tr></tbody>
        </table>
        <div className="inv-foot">
          <div className="terms">
            <b>Remit to</b>
            <br />
            {bank.length ? bank.map((line, i) => <span key={i}>{line}<br /></span>) : <span className="lh-missing">No bank details yet: invoices print without this part.</span>}
          </div>
          <div className="totals">
            <div className="due"><span>Amount due</span><span>USD 4,200.00</span></div>
          </div>
        </div>
        <div className="doc-foot"><span>{footerLine(c)}</span><span>1 / 1</span></div>
      </div>
      <div className="hint" style={{ marginTop: 12 }}>
        Every invoice, cashbook statement, trip ledger, estimate and truck report wears the same logo, colour and footer. Bank details print on invoices only. The footer line prints at the foot of every page in Chrome and Edge.
      </div>
    </div>
  );
}

type CompanyFieldUi = { k: CompanyField; label: string; hint?: string; lines?: number; placeholder?: string };

const COMPANY_UI: (CompanyFieldUi | [CompanyFieldUi, CompanyFieldUi])[] = [
  { k: "legal_name", label: "Company name", placeholder: "Safi Transport and Logistics Limited", hint: "As it should print. Left empty, the company's name in the app is used." },
  { k: "registration_no", label: "Registration", placeholder: "PACRA Reg. No. 120261044060", hint: "With its label, the way it should print: PACRA Reg. No., BRELA Reg. No., RCCM…" },
  { k: "tax_id", label: "Tax number", placeholder: "TPIN 2004440854", hint: "With its label too: TPIN, TIN, NIF…" },
  { k: "address", label: "Address", lines: 2, placeholder: "Plot, street, area, city, country" },
  [
    { k: "contact_phone", label: "Phone", placeholder: "+260 …" },
    { k: "contact_email", label: "Email", placeholder: "accounts@…" },
  ],
  {
    k: "bank_details", label: "Bank details", lines: 4,
    placeholder: "Bank name\nAccount name\nUSD account number\nSWIFT",
    hint: "Printed under “Remit to” on invoices, line by line. Left empty, invoices print without it.",
  },
  {
    k: "document_footer", label: "Footer line",
    placeholder: "Registered office, or a short thank-you",
    hint: "At the foot of every printed page. Left empty, it's the company name with its registration and tax numbers.",
  },
];

// A logo as it's stored: scaled down to at most 640 × 200 (sharp on paper,
// small to keep), as a PNG -- or WebP, then JPEG, if that's too large. An
// SVG is drawn into a PNG at that size.
async function scaleLogo(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) throw new Error("Pick a PNG, JPEG, WebP or SVG image.");
  if (file.size > 10 * 1024 * 1024) throw new Error("That image is over 10 MB. Pick a smaller one.");
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth || 640;
    const h0 = img.naturalHeight || 200;
    const scale = file.type === "image/svg+xml" ? Math.min(640 / w0, 200 / h0) : Math.min(1, 640 / w0, 200 / h0);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const g = canvas.getContext("2d");
    if (!g) throw new Error("This browser can't prepare the image.");
    const opaque = file.type === "image/jpeg";
    if (opaque) {
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, canvas.height);
    }
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const tries: [string, number?][] = opaque ? [["image/jpeg", 0.9], ["image/jpeg", 0.75]] : [["image/png"], ["image/webp", 0.9]];
    for (const [type, quality] of tries) {
      const out = canvas.toDataURL(type, quality);
      if (out.startsWith(`data:${type};`) && out.length <= LOGO_MAX_CHARS) return out;
    }
    throw new Error("That logo is too detailed to keep. Try a simpler image, or a PNG with fewer colours.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function CompanyForm({ onDraft, onSaved }: { onDraft: (c: CompanyDetails) => void; onSaved: () => void }) {
  const saved = useCompany();
  const [v, setV] = useState<Record<CompanyField, string>>({
    legal_name: saved.name,
    registration_no: saved.registration_no ?? "",
    tax_id: saved.tax_id ?? "",
    address: saved.address ?? "",
    contact_phone: saved.contact_phone ?? "",
    contact_email: saved.contact_email ?? "",
    bank_details: saved.bank_details ?? "",
    document_footer: saved.document_footer ?? "",
  });
  const [logo, setLogo] = useState<string | null>(saved.logo);
  const [color, setColor] = useState<string | null>(saved.brand_color);
  const [hexText, setHexText] = useState(saved.brand_color ?? "");
  const [logoBusy, setLogoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  const shown = color ?? DEFAULT_BRAND_COLOR;

  function draft(next: Record<CompanyField, string>, nextLogo: string | null, nextColor: string | null) {
    onDraft({
      name: next.legal_name.trim() || saved.name,
      registration_no: next.registration_no,
      tax_id: next.tax_id,
      address: next.address,
      contact_phone: next.contact_phone,
      contact_email: next.contact_email,
      bank_details: next.bank_details,
      document_footer: next.document_footer,
      logo: nextLogo,
      brand_color: nextColor,
    });
  }

  function change(k: CompanyField, value: string) {
    const next = { ...v, [k]: value };
    setV(next);
    draft(next, logo, color);
  }

  function pickColor(hex: string | null) {
    const value = hex ? hex.toUpperCase() : null;
    setColor(value);
    setHexText(value ?? "");
    draft(v, logo, value);
  }

  async function pickLogo(file: File | undefined) {
    if (!file) return;
    setLogoBusy(true);
    setError(null);
    try {
      const url = await scaleLogo(file);
      setLogo(url);
      draft(v, url, color);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that image.");
    } finally {
      setLogoBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const res = await fetch("/api/admin/company", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...v, logo, brand_color: color }),
    }).catch(() => null);
    setSaving(false);
    if (!res || !res.ok) {
      const body = res ? await res.json().catch(() => ({})) : {};
      return setError(body.error || "Couldn't save. Try again.");
    }
    toast.success("Company details saved");
    onSaved();
  }

  const field = (f: CompanyFieldUi) => (
    <div className="field" key={f.k}>
      <label htmlFor={"co-" + f.k}>{f.label}</label>
      {f.lines ? (
        <textarea id={"co-" + f.k} rows={f.lines} maxLength={COMPANY_MAX[f.k]} placeholder={f.placeholder} value={v[f.k]} onChange={(e) => change(f.k, e.target.value)} />
      ) : (
        <input id={"co-" + f.k} type={f.k === "contact_email" ? "email" : "text"} maxLength={COMPANY_MAX[f.k]} placeholder={f.placeholder} value={v[f.k]} onChange={(e) => change(f.k, e.target.value)} />
      )}
      {f.hint ? <div className="hint">{f.hint}</div> : null}
    </div>
  );

  return (
    <form onSubmit={handleSubmit}>
      {error ? <div className="note bad">{error}</div> : null}
      <div className="field">
        <label htmlFor="co-logo-pick">Logo</label>
        <div className="brand-logo">
          <div className="brand-logo-box">
            {/* eslint-disable-next-line @next/next/no-img-element -- a data URL being previewed */}
            {logo ? <img src={logo} alt="Company logo" /> : <span>No logo</span>}
          </div>
          <button id="co-logo-pick" className="act" type="button" disabled={logoBusy} onClick={() => logoInput.current?.click()}>{logoBusy ? "Preparing…" : logo ? "Replace" : "Upload"}</button>
          <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={(e) => { pickLogo(e.target.files?.[0]); e.target.value = ""; }} />
          {logo ? <button className="act" type="button" onClick={() => { setLogo(null); draft(v, null, color); }}>Remove</button> : null}
        </div>
        <div className="hint">PNG, JPEG, WebP or SVG. A wide logo on a transparent or white background prints best; it&apos;s scaled down for you.</div>
      </div>
      <div className="field">
        <label htmlFor="co-color">Colour</label>
        <div className="brand-swatches">
          {BRAND_SWATCHES.map((sw) => (
            <button
              key={sw.hex}
              type="button"
              className={"sw" + (shown === sw.hex ? " on" : "")}
              style={{ background: sw.hex }}
              title={sw.name}
              aria-label={sw.name}
              aria-pressed={shown === sw.hex}
              onClick={() => pickColor(sw.hex === DEFAULT_BRAND_COLOR ? null : sw.hex)}
            />
          ))}
          <input id="co-color" type="color" value={shown.toLowerCase()} aria-label="Any colour" onChange={(e) => pickColor(e.target.value)} />
          <input
            className="brand-hex"
            type="text"
            maxLength={7}
            placeholder={DEFAULT_BRAND_COLOR}
            aria-label="Colour as #RRGGBB"
            value={hexText}
            onChange={(e) => {
              const t = e.target.value.trim();
              setHexText(t);
              if (!t) pickColor(null);
              else if (HEX_COLOR.test(t)) { setColor(t.toUpperCase()); draft(v, logo, t.toUpperCase()); }
            }}
          />
        </div>
        <div className="hint">For the document title, headings, rules and the amount-due band. A pale colour is darkened for text, so it stays readable.</div>
      </div>
      {COMPANY_UI.map((f, i) => (Array.isArray(f) ? <div className="row" key={i}>{f.map(field)}</div> : field(f)))}
      <button className="primary" type="submit" disabled={saving || logoBusy}>{saving ? "Saving…" : "Save details"}</button>
    </form>
  );
}

// How current the rates are, in words: when they were last updated, when
// the automatic update is next due, and -- since Vercel's scheduled runs
// are best effort -- a warning when one is late, with a button to fetch
// today's rates there and then.
function FxStatusPanel({ fx, canEdit, onRefreshed }: { fx: FxRate[]; canEdit: boolean; onRefreshed: () => Promise<void> }) {
  const timeZone = useCompanyTimeZone();
  const todayIso = today(timeZone);
  const s = fxStatus(fx, todayIso);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setProblem(null);
    const res = await fetch("/api/admin/fx-rates/refresh", { method: "POST" }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res || !res.ok) {
      return setProblem(`${body.error || "Couldn't get today's rates."} Try again in a while, or enter rates by hand on the right.`);
    }
    const updated: string[] = (body.updated ?? []).map((u: { currency: string }) => u.currency);
    const missing: string[] = body.missing ?? [];
    if (updated.length) toast.success(`${andList(updated)} updated to today's rates`);
    else if (!missing.length) toast.success("Every rate is already dated today");
    if (missing.length) {
      setProblem(`${FX_FEED} has no rate for ${andList(missing)}. Enter ${missing.length === 1 ? "it" : "them"} by hand on the right.`);
    }
    await onRefreshed();
  }

  if (s.state === "none") {
    return (
      <div className="fx-status">
        <div className="fx-status-lead">No currencies to update yet.</div>
        <div className="fx-status-text">
          Add a rate for each currency you pay costs in. From then on, each one is updated automatically every {REFRESH_AFTER_DAYS} days.
        </div>
      </div>
    );
  }

  const oldest = s.oldest!;
  const n = s.currencies.length;
  const last = s.currencies.every((c) => c.effectiveOn === oldest.effectiveOn)
    ? `${n === 1 ? `${oldest.currency} was` : `All ${n} rates were`} last updated on ${shortDay(oldest.effectiveOn, todayIso)} (${agoLabel(oldest.age)}).`
    : `The oldest, ${oldest.currency}, was last updated on ${shortDay(oldest.effectiveOn, todayIso)} (${agoLabel(oldest.age)}).`;

  let lead: string;
  let text: string;
  if (s.state === "late") {
    const late = s.late;
    const names = andList(late.map((c) => c.currency));
    lead = late.every((c) => c.age === late[0].age)
      ? `${names} ${late.length === 1 ? "is" : "are"} ${late[0].age} days old.`
      : `${names} ${late.length === 1 ? "is" : "are"} out of date.`;
    text = `The automatic update was due on ${shortDay(late[0].dueOn, todayIso)} and hasn't come through, so costs entered now convert at the old ${late.length === 1 ? "rate" : "rates"}.`;
  } else if (s.state === "due") {
    lead = "New rates are due today.";
    text = `The automatic update runs between ${runWindow(timeZone, todayIso)}. ${last}`;
  } else {
    lead = "Rates are up to date.";
    text = `${last} The next automatic update is due on ${shortDay(s.nextDue!, todayIso)}.`;
  }

  return (
    <div className={`fx-status ${s.state}`} role={s.state === "late" ? "alert" : undefined}>
      <div className="fx-status-lead">{lead}</div>
      <div className="fx-status-text">{text}</div>
      {canEdit ? (
        <div className="fx-status-act">
          <button type="button" className={s.state === "ok" ? "ghost" : "primary"} onClick={refresh} disabled={busy}>
            {busy ? "Getting today's rates…" : "Get today's rates"}
          </button>
          <span className="fx-status-hint">
            From {FX_FEED}, for {andList(s.currencies.map((c) => c.currency).sort())}. Costs already entered keep their rate.
          </span>
        </div>
      ) : s.state === "late" ? (
        <div className="fx-status-text">Ask an owner, an admin or someone in finance to update them.</div>
      ) : null}
      {problem ? <div className="note bad fx-status-problem">{problem}</div> : null}
    </div>
  );
}

function FxList({ fx }: { fx: FxRate[] }) {
  const todayIso = today(useCompanyTimeZone());
  const latest: Record<string, FxRate> = {};
  fx.forEach((r) => { if (!latest[r.currency] || r.effective_on > latest[r.currency].effective_on) latest[r.currency] = r; });
  const status = new Map(fxStatus(fx, todayIso).currencies.map((c) => [c.currency, c]));

  return (
    <ul className="list">
      {fx.length ? fx.map((r) => {
        const per = Number(r.rate_to_usd) > 0 ? 1 / Number(r.rate_to_usd) : 0;
        // The rate costs convert at today, with its age (a future-dated rate isn't one yet).
        const current = status.get(r.currency.trim());
        const inForce = current?.effectiveOn === r.effective_on ? current : null;
        return (
          <li key={r.id}>
            <div>
              <div className="r-title">{r.currency}</div>
              <div className="r-mono">1 {r.currency} = {Number(r.rate_to_usd).toFixed(8)} USD</div>
              <div className="r-tags">
                {latest[r.currency]?.id === r.id ? <span className="pill good">in use</span> : <span className="pill grey">superseded</span>}
                {inForce?.late ? <span className="pill warn">late</span> : null}
              </div>
            </div>
            <div className="r-right">
              <div className="r-amt" style={{ fontSize: 13 }}>{r.currency === "USD" ? "—" : num(per) + " / USD"}</div>
              <div className="r-min">
                {r.effective_on}
                {inForce ? ` · ${agoLabel(inForce.age)}` : ""}
              </div>
            </div>
          </li>
        );
      }) : <li className="empty">No rates yet.</li>}
    </ul>
  );
}

function FxForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const currencies = ["TZS", "ZMW", "CDF", "USD", "RWF", "ZAR"];
  const [currency, setCurrency] = useState(currencies[0]);
  const [per, setPer] = useState("");
  const [effectiveOn, setEffectiveOn] = useState(today(useCompanyTimeZone()));
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const perNum = parseFloat(per);
  const valid = Number.isFinite(perNum) && perNum > 0;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return setError("Enter how many units buy one dollar.");
    setSaving(true);
    setError(null);
    const res = await fetch("/api/admin/fx-rates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currency, unitsPerUsd: perNum, effectiveOn, source: source.trim() || null }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setError(body.error || res.statusText);
    }
    toast.success(`${currency} set at ${num(perNum)} to the dollar`);
    setPer("");
    setSource("");
    await onSaved();
  }

  return (
    <form onSubmit={handleSubmit}>
      {error ? <div className="note bad">{error}</div> : null}
      <div className="field">
        <label htmlFor="xCur">Currency</label>
        <select id="xCur" value={currency} onChange={(e) => { setCurrency(e.target.value); if (e.target.value === "USD") setPer("1"); }}>
          {currencies.map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="xPer">Units per 1 USD</label>
        <input id="xPer" type="number" step="any" min="0" placeholder="2600" value={per} onChange={(e) => setPer(e.target.value)} />
        <div className="hint">Enter it the way it&apos;s quoted — how many of this currency buy one dollar.</div>
      </div>
      <div className={"mirror" + (valid ? " live" : "")}>
        <div className={"big" + (valid ? " on" : "")}>{valid ? `1 ${currency} = ${(1 / perNum).toFixed(8)} USD` : "—"}</div>
        <div className="small">
          {valid
            ? `${num(perNum)} ${currency} to the dollar. A 10,000 ${currency} border fee would post as USD ${(10000 / perNum).toFixed(2)}.`
            : "This is what gets stored and frozen onto every cost entered at this rate."}
        </div>
      </div>
      <div className="field">
        <label htmlFor="xDate">Effective from</label>
        <input id="xDate" type="date" value={effectiveOn} onChange={(e) => setEffectiveOn(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="xSrc">Source</label>
        <input id="xSrc" type="text" placeholder="BoZ / bureau / bank" value={source} onChange={(e) => setSource(e.target.value)} />
      </div>
      <button className="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Add rate"}</button>
      <div className="hint" style={{ marginTop: 9 }}>Rates are never edited — a new row supersedes the old one, and past costs keep the rate they were entered at.</div>
    </form>
  );
}
