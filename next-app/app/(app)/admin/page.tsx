"use client";

import { bootstrapProblem, useBootstrap } from "@/lib/components/Bootstrap";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { num, today, lab } from "@/lib/format";
import { LoadingRows, PageLoading } from "@/lib/components/Loading";
import { PageBand } from "@/lib/components/PageBand";
import type { BootstrapPayload, Customer, Route, FxRate, RouteBorderPath, PaymentMilestone, RouteCostTemplateLine } from "@/lib/types";
import { BILLING_CYCLES, BILLING_LABEL, cycleOf, withAdvance } from "@/lib/billing/periodic";
import { useCompanyTimeZone } from "@/lib/components/CompanyTimeZone";
import { Letterhead, docColorVars, useCompany } from "@/lib/components/Company";
import { BRAND_SWATCHES, COMPANY_MAX, DEFAULT_BRAND_COLOR, HEX_COLOR, LOGO_MAX_CHARS, footerLine, splitLines, type CompanyDetails, type CompanyField } from "@/lib/company";
import { dayLabel } from "@/lib/reports/periods";
import { FX_FEED, REFRESH_AFTER_DAYS, agoLabel, andList, fxStatus, runWindow, shortDay } from "@/lib/fx/schedule";

// Mirrors lib/estimates/validateCostTemplate.ts's ESTIMATE_CATEGORIES --
// duplicated client-side the same way the Cost Docket's own CATS list is
// duplicated per file rather than shared across the server/client
// boundary for a small constant array.
const ESTIMATE_CATS = [
  "fuel", "border_fees", "customs_duty", "clearing_agent", "tolls",
  "weighbridge", "permits", "escort", "demurrage", "detention",
  "repairs", "tyres", "police", "other",
];

type CostTemplateRow = Pick<RouteCostTemplateLine, "category" | "amount" | "currency" | "basis">;

type FieldType = "text" | "number" | "date" | "bool" | "select" | "fk" | "tags";

type FieldConfig = {
  k: string;
  label: string;
  type: FieldType;
  req?: boolean;
  half?: boolean;
  def?: string | number | boolean | ((timeZone: string) => string);
  hint?: string;
  opts?: string[];
  // What each option shows, when its stored value isn't readable as is.
  optLabels?: Record<string, string>;
  from?: "customers" | "routes";
  lab?: string;
};

type RowView = { t: string; s?: string; m?: string; r?: string; off?: boolean; tag?: [string, string] };

// Mirrors lib/auth/permissions.ts -- UI convenience only (hides actions a
// role can't use), the route handlers are the real check.
const CAN_EDIT_FLEET = ["owner", "admin", "ops"];
const CAN_EDIT_COMMERCIAL = ["owner", "admin", "finance"];
const CAN_MANAGE_TEAM = ["owner", "admin"];

// Client-side UI config only -- labels, hints, field types, select options.
// Deliberately NOT the security boundary (that's lib/admin/entities.ts,
// server-only); this just drives what the form looks like. `permission`
// mirrors that file's field of the same name (fleet vs. commercial data).
const ENT_UI: Record<string, { label: string; permission: "fleet" | "commercial"; fields: FieldConfig[]; row: (r: Record<string, unknown>, data: BootstrapPayload, timeZone: string) => RowView }> = {
  customers: {
    label: "Customers",
    permission: "commercial",
    fields: [
      { k: "name", label: "Name", type: "text", req: true },
      { k: "country", label: "Country", type: "select", opts: ["ZM", "TZ", "CD", "RW", "Other"] },
      { k: "tpin", label: "Tax ID / TPIN", type: "text" },
      { k: "contact_name", label: "Contact", type: "text", half: true },
      { k: "contact_phone", label: "Phone", type: "text", half: true },
      { k: "contact_email", label: "Email", type: "text" },
      { k: "payment_terms", label: "Payment terms", type: "text", def: "50% on loading, 50% on delivery. USD only.", hint: "Printed on their invoices." },
      { k: "payment_days", label: "Days to pay", type: "number", def: 0, hint: "0 means due on presentation." },
      {
        k: "billing", label: "Billing", type: "select", opts: BILLING_CYCLES, optLabels: BILLING_LABEL, def: "per_trip",
        hint: "Monthly or bi-weekly (1st–15th, then 16th–month end): one invoice a period for the trips delivered in it, raised from Billing → By period. With an advance, each trip's advance (the payment-schedule steps that don't need the POD) is still invoiced on its own. Update Payment terms to match.",
      },
      { k: "is_active", label: "Active", type: "bool", def: true },
    ],
    row: (r) => ({
      t: String(r.name), s: [r.country, r.tpin].filter(Boolean).join(" · "),
      m: String(r.contact_email || r.contact_phone || ""), r: r.payment_days ? r.payment_days + "d" : "on presentation", off: !r.is_active,
      tag: cycleOf(r.billing as string)
        ? ["violet", withAdvance(r.billing as string)
          ? `${cycleOf(r.billing as string) === "monthly" ? "monthly" : "bi-weekly"}, advance per trip`
          : `billed ${cycleOf(r.billing as string) === "monthly" ? "monthly" : "bi-weekly"}`]
        : undefined,
    }),
  },
  trucks: {
    label: "Trucks",
    permission: "fleet",
    fields: [
      { k: "fleet_no", label: "Fleet number", type: "text", req: true, half: true },
      { k: "truck_type", label: "Type", type: "select", opts: ["flatbed", "tanker", "tipper", "other"], def: "flatbed", half: true },
      { k: "make_model", label: "Make / model", type: "text", def: "SHACMAN X3000", half: true },
      { k: "horse_reg", label: "Horse registration", type: "text", req: true, half: true },
      { k: "trailer_reg", label: "Current trailer", type: "text", half: true, hint: "The trailer on this truck now. Each trip records the one it loads with, and starting a load with a different trailer updates this." },
      { k: "tank_capacity_l", label: "Tank capacity (litres)", type: "number" },
      { k: "purchase_date", label: "Purchase date", type: "date", hint: "Anchors the breakeven projection on the Reports page." },
      { k: "is_active", label: "Active", type: "bool", def: true },
    ],
    row: (r) => ({
      t: String(r.fleet_no), s: [r.truck_type !== "flatbed" ? r.truck_type : null, r.make_model].filter(Boolean).join(" · "), m: [r.horse_reg, r.trailer_reg].filter(Boolean).join(" / "),
      r: r.tank_capacity_l ? r.tank_capacity_l + " L" : "", off: !r.is_active,
    }),
  },
  drivers: {
    label: "Drivers",
    permission: "fleet",
    fields: [
      { k: "full_name", label: "Full name", type: "text", req: true },
      { k: "phone", label: "Phone", type: "text", half: true },
      { k: "nationality", label: "Nationality", type: "select", opts: ["TZ", "ZM", "CD", "RW", "Other"], half: true },
      { k: "licence_no", label: "Licence number", type: "text", half: true },
      { k: "passport_no", label: "Passport number", type: "text", half: true },
      { k: "is_active", label: "Active", type: "bool", def: true },
    ],
    row: (r) => ({
      t: String(r.full_name), s: String(r.phone || ""),
      m: [r.licence_no && "Lic " + r.licence_no, r.passport_no && "PP " + r.passport_no].filter(Boolean).join(" · "),
      r: String(r.nationality || ""), off: !r.is_active,
    }),
  },
  routes: {
    label: "Routes",
    permission: "fleet",
    fields: [
      { k: "name", label: "Route name", type: "text", req: true },
      { k: "origin", label: "Origin", type: "text", req: true, half: true },
      { k: "destination", label: "Destination", type: "text", req: true, half: true },
      { k: "distance_km", label: "Distance (km)", type: "number", half: true },
      { k: "target_days", label: "Target days", type: "number", half: true, hint: "Trips past this show as late." },
      { k: "borders", label: "Borders", type: "tags", hint: "Comma separated, in crossing order." },
    ],
    row: (r) => ({
      t: String(r.name), s: ((r.borders as string[]) || []).join(" → ") || "no borders listed", m: `${r.origin} → ${r.destination}`,
      r: [r.distance_km && r.distance_km + " km", r.target_days && r.target_days + "d"].filter(Boolean).join(" · "),
    }),
  },
  rate_cards: {
    label: "Rate cards",
    permission: "commercial",
    fields: [
      { k: "customer_id", label: "Customer", type: "fk", from: "customers", lab: "name", req: true },
      { k: "route_id", label: "Route", type: "fk", from: "routes", lab: "name", req: true },
      { k: "commodity", label: "Commodity", type: "text" },
      { k: "rate_amount", label: "Rate", type: "number", req: true, half: true },
      { k: "rate_currency", label: "Currency", type: "select", opts: ["USD"], def: "USD", half: true },
      { k: "rate_basis", label: "Basis", type: "select", opts: ["per_trip", "per_tonne", "per_cbm"], def: "per_trip", half: true },
      { k: "valid_from", label: "Valid from", type: "date", def: today, half: true },
      { k: "valid_to", label: "Valid to", type: "date", hint: "Blank while it's current." },
    ],
    row: (r, data, timeZone) => ({
      t: data.customers.find((c) => c.id === r.customer_id)?.name || "—",
      s: data.routes.find((x) => x.id === r.route_id)?.name || "—",
      m: [r.commodity, (r.rate_basis as string)?.replace("_", " ")].filter(Boolean).join(" · "),
      r: `${r.rate_currency} ${num(r.rate_amount as number)}`,
      tag: r.valid_to && (r.valid_to as string) < today(timeZone) ? ["grey", "expired"] : ["good", "current"],
    }),
  },
};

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

  const masters: Record<string, unknown[]> = {
    customers: data.customers, trucks: data.trucks, drivers: data.drivers, routes: data.routes, rate_cards: data.rateCards,
  };

  const canEditView = (v: ViewKey): boolean => {
    if (v === "team" || v === "api_keys" || v === "company") return false;
    const permission = v === "fx" || v === "payment_schedule" ? "commercial" : ENT_UI[v].permission;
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
              : v === "fx" ? data.fx.length : v === "team" ? team?.length ?? 0 : masters[v].length,
        }))}
        tab={view}
        onTab={(v) => { setView(v as ViewKey); setSelected(null); setCreating(false); setCompanyDraft(null); }}
      />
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
          ) : view === "payment_schedule" ? (
            <div className="empty">Configure how customers without their own schedule are invoiced, on the right.</div>
          ) : view === "api_keys" ? (
            apiKeys ? (
              <ApiKeyList keys={apiKeys} canManage={canManageKeys} onRevoked={loadApiKeys} />
            ) : (
              <LoadingRows rows={3} />
            )
          ) : (
            <EntityList
              entity={view}
              rows={masters[view]}
              data={data}
              selected={selected}
              onSelect={(id) => { setSelected(id); setCreating(false); }}
            />
          )}
        </div>
        <div className="panel">
          <div className="panel-head"><h2>{view === "fx" ? "Add a rate" : view === "company" ? "Details" : view === "team" ? (creating ? "Invite" : "Team member") : view === "payment_schedule" ? "Default schedule" : view === "api_keys" ? "New key" : selected ? "Edit" : creating ? "New" : "Detail"}</h2></div>
          <div className="panel-body">
            {view === "fx" ? (
              canEdit ? <FxForm onSaved={ratesChanged} /> : <div className="empty">You have read-only access to exchange rates.</div>
            ) : view === "company" ? (
              <CompanyForm onDraft={setCompanyDraft} onSaved={() => router.refresh()} />
            ) : view === "payment_schedule" ? (
              <PaymentScheduleEditor canEdit={canEdit} />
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
            ) : creating || selected ? (
              <EntityForm
                key={view + ":" + (selected ?? "new")}
                entity={view}
                id={selected}
                data={data}
                onSaved={async () => { await load(); setSelected(null); setCreating(false); }}
                onCancel={() => { setSelected(null); setCreating(false); }}
                canEdit={canEdit}
              />
            ) : (
              <div className="empty">Pick a record, or add a new one.</div>
            )}
          </div>
        </div>
      </div>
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
        <table>
          <thead><tr><th>Description</th><th className="num">Amount</th></tr></thead>
          <tbody><tr><td>Freight, Dar es Salaam → Lubumbashi, 1 × 40 ft</td><td className="num">USD 4,200.00</td></tr></tbody>
        </table>
        <div className="totals">
          <div className="due"><span>Amount due</span><span>USD 4,200.00</span></div>
        </div>
        <div className="terms">
          <b>Remit to</b>
          <br />
          {bank.length ? bank.map((line, i) => <span key={i}>{line}<br /></span>) : <span className="lh-missing">No bank details yet: invoices print without this part.</span>}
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

function EntityList({
  entity,
  rows,
  data,
  selected,
  onSelect,
}: {
  entity: ViewKey;
  rows: unknown[];
  data: BootstrapPayload;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const timeZone = useCompanyTimeZone();
  const ui = ENT_UI[entity];
  return (
    <ul className="list">
      {rows.length ? rows.map((raw) => {
        const r = raw as Record<string, unknown> & { id: string };
        const v = ui.row(r, data, timeZone);
        return (
          <li key={r.id} className={"tap" + (selected === r.id ? " sel" : "") + (v.off ? " off" : "")} onClick={() => onSelect(r.id)}>
            <div>
              <div className="r-title">{v.t}</div>
              {v.s ? <div className="r-sub">{v.s}</div> : null}
              {v.m ? <div className="r-mono">{v.m}</div> : null}
              {v.off ? <div className="r-tags"><span className="pill grey">inactive</span></div>
                : v.tag ? <div className="r-tags"><span className={"pill " + v.tag[0]}>{v.tag[1]}</span></div> : null}
            </div>
            <div className="r-right"><div className="r-min">{v.r || ""}</div></div>
          </li>
        );
      }) : <li className="empty">No {ui.label.toLowerCase()} yet.</li>}
    </ul>
  );
}

function EntityForm({
  entity,
  id,
  data,
  onSaved,
  onCancel,
  canEdit,
}: {
  entity: ViewKey;
  id: string | null;
  data: BootstrapPayload;
  onSaved: () => Promise<void>;
  onCancel: () => void;
  canEdit: boolean;
}) {
  const timeZone = useCompanyTimeZone();
  const ui = ENT_UI[entity];
  const masters: Record<string, unknown[]> = {
    customers: data.customers, trucks: data.trucks, drivers: data.drivers, routes: data.routes, rate_cards: data.rateCards,
  };
  const existing = id ? (masters[entity].find((r) => (r as { id: string }).id === id) as Record<string, unknown> | undefined) : null;

  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const v: Record<string, unknown> = {};
    for (const f of ui.fields) {
      if (existing) v[f.k] = existing[f.k];
      else v[f.k] = typeof f.def === "function" ? f.def(timeZone) : f.def ?? (f.type === "bool" ? false : "");
    }
    return v;
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function setField(k: string, v: unknown) {
    setValues((prev) => ({ ...prev, [k]: v }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    for (const f of ui.fields) {
      if (f.req && (values[f.k] === null || values[f.k] === "" || values[f.k] === undefined)) {
        return setError(`${f.label} is required.`);
      }
    }
    setSaving(true);
    setError(null);
    const payload: Record<string, unknown> = {};
    for (const f of ui.fields) {
      payload[f.k] = f.type === "tags"
        ? String(values[f.k] || "").split(",").map((s) => s.trim()).filter(Boolean)
        : values[f.k];
    }
    const res = id
      ? await fetch(`/api/admin/${entity}/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
      : await fetch(`/api/admin/${entity}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setError(body.error || res.statusText);
    }
    toast.success("Saved");
    await onSaved();
  }

  async function toggle() {
    if (!id || !existing) return;
    setSaving(true);
    const nowActive = !existing.is_active;
    await fetch(`/api/admin/${entity}/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: nowActive }),
    });
    setSaving(false);
    toast.success(nowActive ? "Reactivated" : "Deactivated");
    await onSaved();
  }

  const rows: FieldConfig[][] = [];
  for (let i = 0; i < ui.fields.length; ) {
    const f = ui.fields[i];
    if (f.half && ui.fields[i + 1]?.half) { rows.push([f, ui.fields[i + 1]]); i += 2; }
    else { rows.push([f]); i += 1; }
  }

  return (
    <>
      <form onSubmit={handleSubmit}>
        {error ? <div className="note bad">{error}</div> : null}
        {rows.map((group, idx) => (
          <div key={idx} className={group.length > 1 ? "row" : undefined}>
            {group.map((f) => (
              <Field key={f.k} field={f} value={values[f.k]} onChange={(v) => setField(f.k, v)} customers={data.customers} routes={data.routes} disabled={!canEdit} />
            ))}
          </div>
        ))}
        {canEdit ? (
          <>
            <button className="primary" type="submit" disabled={saving}>{saving ? "Saving…" : id ? "Save changes" : "Create"}</button>
            {id && ui.fields.some((f) => f.k === "is_active") ? (
              <button className="ghost danger" type="button" disabled={saving} onClick={toggle}>
                {existing?.is_active ? "Deactivate" : "Reactivate"}
              </button>
            ) : null}
          </>
        ) : null}
        <button className="ghost" type="button" onClick={onCancel}>Cancel</button>
      </form>
      {entity === "routes" && id ? (
        <RouteBorderPaths
          routeId={id}
          paths={data.routeBorderPaths.filter((p) => p.route_id === id)}
          canEdit={canEdit}
          onChanged={onSaved}
        />
      ) : null}
      {entity === "routes" && id ? (
        <RouteCostTemplate routeId={id} canEdit={canEdit} />
      ) : null}
      {entity === "customers" && id ? (
        <CustomerPaymentSchedule customerId={id} canEdit={canEdit} />
      ) : null}
    </>
  );
}

function RouteBorderPaths({
  routeId,
  paths,
  canEdit,
  onChanged,
}: {
  routeId: string;
  paths: RouteBorderPath[];
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [borders, setBorders] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    const res = await fetch(`/api/admin/routes/${routeId}/paths`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: label.trim(),
        borders: borders.split(",").map((s) => s.trim()).filter(Boolean),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return setError(body.error || res.statusText);
    }
    toast.success("Alternate path added");
    setLabel("");
    setBorders("");
    setAdding(false);
    await onChanged();
  }

  async function handleRemove(pathId: string) {
    if (!confirm("Remove this alternate path?")) return;
    const res = await fetch(`/api/admin/routes/${routeId}/paths/${pathId}`, { method: "DELETE" });
    if (res.ok) {
      toast.success("Removed");
      await onChanged();
    }
  }

  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <div className="panel-head"><h2>Alternate border paths</h2></div>
      <div className="panel-body">
        <div className="hint" style={{ marginBottom: 10 }}>
          The route&apos;s own Borders field above is the default. Add alternates here for trips that cross elsewhere.
        </div>
        {paths.length ? (
          <ul className="list" style={{ marginBottom: canEdit ? 13 : 0 }}>
            {paths.map((p) => (
              <li key={p.id}>
                <div>
                  <div className="r-title">{p.label}</div>
                  <div className="r-mono">{p.borders.join(" → ")}</div>
                </div>
                {canEdit ? <button className="x" onClick={() => handleRemove(p.id)}>✕</button> : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="d-hint" style={{ marginBottom: canEdit ? 13 : 0 }}>No alternates yet — this route only has its default path.</div>
        )}
        {canEdit ? (
          adding ? (
            <form onSubmit={handleAdd}>
              {error ? <div className="note bad">{error}</div> : null}
              <div className="field">
                <label htmlFor="pathLabel">Label</label>
                <input id="pathLabel" type="text" placeholder="e.g. Via Mokambo" value={label} onChange={(e) => setLabel(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pathBorders">Borders</label>
                <input id="pathBorders" type="text" placeholder="Tunduma/Nakonde, Mokambo" value={borders} onChange={(e) => setBorders(e.target.value)} />
                <div className="hint">Comma separated, in crossing order.</div>
              </div>
              <button className="primary" type="submit" disabled={saving}>{saving ? "Adding…" : "Add path"}</button>
              <button className="ghost" type="button" onClick={() => setAdding(false)}>Cancel</button>
            </form>
          ) : (
            <button className="act" type="button" onClick={() => setAdding(true)}>+ Add alternate path</button>
          )
        ) : null}
      </div>
    </div>
  );
}

// A route's expected cost breakdown -- the cost-side counterpart to
// rate_cards, used by the Estimator page. Unlike a payment schedule,
// there's no org-wide fallback and no "must sum to something" constraint:
// each line is independent, and a route with none just has no estimate yet.
function RouteCostTemplate({ routeId, canEdit }: { routeId: string; canEdit: boolean }) {
  const [lines, setLines] = useState<RouteCostTemplateLine[] | null>(null);

  async function load() {
    const res = await fetch(`/api/admin/routes/${routeId}/cost-template`);
    const body = res.ok ? await res.json() : { lines: [] };
    setLines(body.lines);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetching this route's cost template when the selected route changes
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally re-runs only when routeId changes; load is recreated every render
  }, [routeId]);

  async function save(rows: CostTemplateRow[]) {
    const res = await fetch(`/api/admin/routes/${routeId}/cost-template`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lines: rows }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || res.statusText);
    }
    await load();
  }

  if (!lines) return null;
  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <div className="panel-head"><h2>Cost template</h2></div>
      <div className="panel-body">
        <div className="hint" style={{ marginBottom: 13 }}>
          Expected costs for this route, used by the Estimator page. A route with no lines here just won&apos;t show an estimate yet.
        </div>
        <CostTemplateEditor initial={lines} canEdit={canEdit} onSave={save} />
      </div>
    </div>
  );
}

function CostTemplateEditor({
  initial,
  canEdit,
  onSave,
}: {
  initial: CostTemplateRow[];
  canEdit: boolean;
  onSave: (rows: CostTemplateRow[]) => Promise<void>;
}) {
  const [rows, setRows] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing local edit state when the parent's fetch resolves or the selected route changes
    setRows(initial);
  }, [initial]);

  const valid = rows.every((r) => ESTIMATE_CATS.includes(r.category) && Number(r.amount) > 0);

  function update(i: number, patch: Partial<CostTemplateRow>) {
    setRows((cur) => cur.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await onSave(rows);
      toast.success("Cost template saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {error ? <div className="note bad">{error}</div> : null}
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 9, alignItems: "flex-end", marginBottom: 11, flexWrap: "wrap" }}>
          <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 150 }}>
            <label htmlFor={`ctCat${i}`}>Category</label>
            <select id={`ctCat${i}`} value={r.category} disabled={!canEdit} onChange={(e) => update(i, { category: e.target.value })}>
              {ESTIMATE_CATS.map((c) => <option key={c} value={c}>{lab(c).replace(/^./, (x) => x.toUpperCase())}</option>)}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 0, width: 110 }}>
            <label htmlFor={`ctAmt${i}`}>Amount (USD)</label>
            <input id={`ctAmt${i}`} type="number" step="0.01" min="0" value={r.amount} disabled={!canEdit} onChange={(e) => update(i, { amount: Number(e.target.value) })} />
          </div>
          <div className="field" style={{ marginBottom: 0, width: 130 }}>
            <label htmlFor={`ctBasis${i}`}>Basis</label>
            <select id={`ctBasis${i}`} value={r.basis} disabled={!canEdit} onChange={(e) => update(i, { basis: e.target.value as RouteCostTemplateLine["basis"] })}>
              <option value="per_trip">Per trip</option>
              <option value="per_tonne">Per tonne</option>
              <option value="per_cbm">Per m³</option>
              <option value="per_km">Per km</option>
            </select>
          </div>
          {canEdit ? <button className="x" type="button" onClick={() => setRows((cur) => cur.filter((_, idx) => idx !== i))}>✕</button> : null}
        </div>
      ))}
      {canEdit ? (
        <>
          <button
            className="ghost"
            type="button"
            style={{ width: "auto", marginTop: 0 }}
            onClick={() => setRows((cur) => [...cur, { category: ESTIMATE_CATS[0], amount: 0, currency: "USD", basis: "per_trip" }])}
          >
            + Add cost line
          </button>
          <div style={{ marginTop: 11 }}>
            <button className="primary" type="button" disabled={saving || !valid} onClick={handleSave}>
              {saving ? "Saving…" : "Save cost template"}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

// Shared row-editor for a payment schedule: an ordered list of named,
// percentage milestones. Used both for the organization's default (which
// can never be empty -- allowEmpty false) and a customer's own override
// (empty means "stop overriding, fall back to the default" -- allowEmpty
// true). The whole list is replaced atomically on save, not edited
// incrementally, since percentages only make sense validated as a set.
function MilestoneEditor({
  initial,
  allowEmpty,
  canEdit,
  onSave,
}: {
  initial: PaymentMilestone[];
  allowEmpty: boolean;
  canEdit: boolean;
  onSave: (rows: PaymentMilestone[]) => Promise<void>;
}) {
  const [rows, setRows] = useState<PaymentMilestone[]>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // A row saved before amounts existed has none -- fall back to its
    // existing pct as a starting amount, which reproduces the exact same
    // percentages if saved unchanged (sum of pct is already 100).
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing local edit state when the parent's fetch resolves or the selected customer changes
    setRows(initial.map((r) => ({ ...r, amount: r.amount ?? r.pct })));
  }, [initial]);

  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const rowsValid = rows.every((r) => r.label.trim() && Number(r.amount) > 0);
  const valid = rows.length === 0 ? allowEmpty : total > 0 && rowsValid;

  function update(i: number, patch: Partial<PaymentMilestone>) {
    setRows((cur) => cur.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await onSave(rows);
      toast.success("Payment schedule saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {error ? <div className="note bad">{error}</div> : null}
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 9, alignItems: "flex-end", marginBottom: 11 }}>
          <div className="field" style={{ marginBottom: 0, flex: 1 }}>
            <label htmlFor={`msLabel${i}`}>Label</label>
            <input id={`msLabel${i}`} type="text" placeholder="e.g. On loading" value={r.label} disabled={!canEdit} onChange={(e) => update(i, { label: e.target.value })} />
          </div>
          <div className="field" style={{ marginBottom: 0, width: 110 }}>
            <label htmlFor={`msAmt${i}`}>Amount (USD)</label>
            <input id={`msAmt${i}`} type="number" step="0.01" min="0" value={r.amount ?? ""} disabled={!canEdit} onChange={(e) => update(i, { amount: e.target.value === "" ? null : Number(e.target.value) })} />
          </div>
          <div className="hint" style={{ marginBottom: 10, width: 56, textAlign: "right" }}>
            {total > 0 && r.amount ? `${((Number(r.amount) / total) * 100).toFixed(2)}%` : ""}
          </div>
          <div className="check" style={{ marginBottom: 10 }}>
            <input type="checkbox" id={`msPod${i}`} checked={r.requires_pod} disabled={!canEdit} onChange={(e) => update(i, { requires_pod: e.target.checked })} />
            <label htmlFor={`msPod${i}`}>Needs POD</label>
          </div>
          {canEdit ? <button className="x" type="button" onClick={() => setRows((cur) => cur.filter((_, idx) => idx !== i))}>✕</button> : null}
        </div>
      ))}
      {canEdit ? (
        <>
          <button className="ghost" type="button" style={{ width: "auto", marginTop: 0 }} onClick={() => setRows((cur) => [...cur, { label: "", amount: null, pct: 0, requires_pod: false }])}>
            + Add milestone
          </button>
          <div className="hint" style={{ margin: "11px 0" }}>
            {rows.length === 0
              ? (allowEmpty ? "No rows — using the organization's default schedule." : "At least one milestone is required.")
              : `Total: $${total.toFixed(2)}. A trip whose freight is $${total.toFixed(2)} is invoiced exactly these amounts; any other trip is invoiced the same shares of its own freight.`}
          </div>
          <button className="primary" type="button" disabled={saving || !valid} onClick={handleSave}>
            {saving ? "Saving…" : "Save schedule"}
          </button>
        </>
      ) : null}
    </div>
  );
}

function PaymentScheduleEditor({ canEdit }: { canEdit: boolean }) {
  const [milestones, setMilestones] = useState<PaymentMilestone[] | null>(null);

  async function load() {
    const res = await fetch("/api/admin/payment-schedule");
    const body = res.ok ? await res.json() : { milestones: [] };
    setMilestones(body.milestones);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- standard fetch-on-mount
    load();
  }, []);

  async function save(rows: PaymentMilestone[]) {
    const res = await fetch("/api/admin/payment-schedule", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ milestones: rows }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || res.statusText);
    }
    await load();
  }

  if (!milestones) return <LoadingRows rows={3} />;
  return (
    <div>
      <div className="hint" style={{ marginBottom: 13 }}>
        How customers without their own custom schedule are invoiced — any number of named milestones, not just loading/delivery. Type each one&apos;s typical dollar amount; the percentage of the total is calculated automatically.
      </div>
      <MilestoneEditor initial={milestones} allowEmpty={false} canEdit={canEdit} onSave={save} />
    </div>
  );
}

function CustomerPaymentSchedule({ customerId, canEdit }: { customerId: string; canEdit: boolean }) {
  const [milestones, setMilestones] = useState<PaymentMilestone[] | null>(null);

  async function load() {
    const res = await fetch(`/api/admin/customers/${customerId}/payment-schedule`);
    const body = res.ok ? await res.json() : { milestones: [] };
    setMilestones(body.milestones);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetching this customer's schedule override when the selected customer changes
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally re-runs only when customerId changes; load is recreated every render
  }, [customerId]);

  async function save(rows: PaymentMilestone[]) {
    const res = await fetch(`/api/admin/customers/${customerId}/payment-schedule`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ milestones: rows }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || res.statusText);
    }
    await load();
  }

  if (!milestones) return null;
  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <div className="panel-head"><h2>Payment schedule</h2></div>
      <div className="panel-body">
        <div className="hint" style={{ marginBottom: 13 }}>
          {milestones.length
            ? "This customer has a custom schedule, overriding the organization's default."
            : "Using the organization's default schedule — add rows below to override it just for this customer."}
        </div>
        <MilestoneEditor initial={milestones} allowEmpty canEdit={canEdit} onSave={save} />
      </div>
    </div>
  );
}

function Field({
  field,
  value,
  onChange,
  customers,
  routes,
  disabled,
}: {
  field: FieldConfig;
  value: unknown;
  onChange: (v: unknown) => void;
  customers: Customer[];
  routes: Route[];
  disabled: boolean;
}) {
  const id = "af_" + field.k;

  let control: React.ReactNode;
  if (field.type === "bool") {
    return (
      <div className="check">
        <input type="checkbox" id={id} checked={Boolean(value)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <label htmlFor={id}>{field.label}</label>
      </div>
    );
  } else if (field.type === "select") {
    control = (
      <select id={id} value={String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {field.opts!.map((o) => <option key={o} value={o}>{field.optLabels?.[o] ?? o}</option>)}
      </select>
    );
  } else if (field.type === "fk") {
    const src = (field.from === "customers" ? customers : routes).filter((r) => r.is_active !== false);
    control = (
      <select id={id} value={String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {src.map((o) => <option key={o.id} value={o.id}>{(o as unknown as Record<string, string>)[field.lab!]}</option>)}
      </select>
    );
  } else if (field.type === "tags") {
    control = <input id={id} type="text" value={Array.isArray(value) ? value.join(", ") : String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  } else {
    control = (
      <input
        id={id}
        type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
        step={field.type === "number" ? "any" : undefined}
        value={String(value ?? "")}
        disabled={disabled}
        onChange={(e) => onChange(field.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value)}
      />
    );
  }

  return (
    <div className="field">
      <label htmlFor={id}>{field.label}{field.req ? " *" : ""}</label>
      {control}
      {field.hint ? <div className="hint">{field.hint}</div> : null}
    </div>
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
