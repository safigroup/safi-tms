import "server-only";
import { createAdminClientInternal } from "@/lib/supabase/admin";
import type { QuoteRequestInput, QuoteRequestSaved } from "./requests";

// Emails the company's owners and admins about a new quote request, with
// Reply-To set to the shipper when they gave an email. Like the demo
// request email it does nothing until RESEND_API_KEY is set, runs after
// the visitor has their answer, and only logs a failure: the request is
// saved and waiting in Quote requests either way. QUOTE_REQUEST_FROM (else
// DEMO_REQUEST_FROM) is the sender; without either it's Resend's test
// sender, which only reaches the Resend account's own address.
const DEFAULT_FROM = "Safi TMS <onboarding@resend.dev>";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const PACKING: Record<QuoteRequestInput["packing"], string> = { container_40: "40ft container", container_20: "20ft container", loose: "Loose or bagged" };

export async function notifyQuoteRequest(input: QuoteRequestInput, saved: QuoteRequestSaved, appOrigin: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn("[notifyQuoteRequest] RESEND_API_KEY is not set; no email sent");
    return;
  }
  try {
    const admin = createAdminClientInternal();
    const { data: members, error } = await admin.from("memberships").select("user_id").eq("org_id", saved.orgId).in("role", ["owner", "admin"]);
    if (error) throw new Error(`memberships lookup failed: ${error.message}`);
    const users = await Promise.all((members ?? []).map((m) => admin.auth.admin.getUserById(m.user_id)));
    const to = users.map((u) => u.data.user?.email).filter((e): e is string => !!e);
    if (!to.length) throw new Error("no owner or admin has an email address");

    const rows: [string, string | null][] = [
      ["Route", saved.routeLabel],
      ["Price shown", saved.priceShownUsd !== null ? `From USD ${saved.priceShownUsd.toLocaleString("en-US")}` : "On request"],
      ["Cargo", input.cargo],
      ["Packed as", PACKING[input.packing]],
      ["Weight", input.weightT !== null ? `${input.weightT} t` : null],
      ["Ready to load", input.readyOn],
      ["Name", input.name],
      ["Company", input.company],
      ["Phone / WhatsApp", input.phone],
      ["Email", input.email],
      ["Message", input.message],
      ["Language", input.lang === "fr" ? "French" : "English"],
    ];
    const shown = rows.filter((r): r is [string, string] => !!r[1]);
    const url = `${appOrigin}/quotes`;
    const subject = `Quote request ${saved.ref}: ${saved.routeLabel}`;
    const html = `<p>A new quote request came in from your quote page.</p>`
      + `<table cellpadding="6" style="border-collapse:collapse">${shown.map(([k, v]) => `<tr><td style="color:#667085">${esc(k)}</td><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>`).join("")}</table>`
      + `<p><a href="${esc(url)}">Open Quote requests in Safi TMS</a></p>`;
    const text = `A new quote request came in from your quote page.\n\n${shown.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nOpen Quote requests: ${url}`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.QUOTE_REQUEST_FROM || process.env.DEMO_REQUEST_FROM || DEFAULT_FROM,
        to,
        ...(input.email ? { reply_to: input.email } : {}),
        subject,
        html,
        text,
      }),
    });
    if (!res.ok) throw new Error(`Resend responded ${res.status}: ${await res.text()}`);
  } catch (err) {
    console.error("[notifyQuoteRequest]", err instanceof Error ? err.message : err);
  }
}
