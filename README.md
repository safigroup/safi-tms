# Safi TMS

A transport management system for **Safi Transport and Logistics Limited** — trip tracking, cost capture, document management, billing, and per-truck financial reporting for cross-border freight (Zambia / Tanzania / DRC corridor).

Production: https://safitms.com — the app lives in `next-app/`. `www.safitms.com` and the old `next-app-mocha-psi.vercel.app` redirect there. The domain is registered at Squarespace, and its DNS records are managed there: `A @ → 216.198.79.1` and `CNAME www →` the project's Vercel CNAME.

## What this is

A Next.js 16 (App Router, TypeScript) application, deployed on Vercel. All database and storage access goes through server-side API routes using a Supabase `service_role` key — the browser never talks to Supabase directly, and every route resolves the caller's organization and role first (`lib/auth/getAuthedOrgContext.ts`) before touching any data. This replaced an earlier single-file `index.html` app that talked to Supabase directly from the browser with the anon key; that file, `vendor/`, and `archives/` at the repo root are leftover from that architecture and are no longer where active development happens (see **Legacy `index.html` app** below — it is, as of this writing, still technically live).

### Views

- **Board** — trip lifecycle: draft → allocated → loading → in transit → at border → delivered → POD received → invoiced → closed. A new trip has only a planned load date; its actual load date (which days running, the revenue month and the truck reports count from) is set when it starts loading. Routes can have multiple alternate border-crossing paths (e.g. via Kasumbalesa or via Mokambo); owner/admin can retroactively edit trip details with a field-level audit trail. The page opens on a navy band with the day's figures (each one a filter) and + New trip, and two views, remembered in the browser: a compact **Table** (trip, truck and driver, where it is, timing against the route's usual days, what it needs next, margin) and **By stage** (a column per stage, Planned → Ready to close). The trip opens as a panel over the table or the columns (full screen on a phone; Esc, × or a click outside closes it) with its next step first: one button (Start loading, Depart, Arrived/Cleared a border, Mark delivered, Add POD, Raise invoice, Close trip) and **When?** for a step logged late, then its route line, money and Details / History. **+ New trip** opens a pop-up: the job (with the customer's PO or booking reference, printed on the invoice), truck cards (free first, then soonest back), several trucks for one job (one trip each), and beside it the Estimator's expected costs and margin, how it will be billed and any overdue invoices. It can start from an earlier trip. Each trip has **Notes** (short updates with who and when; the latest shows on the list), and under **Ready to close** several trips can be ticked and closed together. **Share tracking** sends the customer a link (safitms.com/t/…) showing the trip's status, steps, border times, expected delivery, shared notes and, after delivery, the signed POD; never prices or costs. It works until 30 days after delivery.
- **Cost docket** — record trip costs (fuel with liters/price-per-liter auto-costing, border fees, tolls, etc.) with receipt photos; bulk-import costs from CSV/Excel; bulk-select and delete ledger entries; print a trip's full cost ledger; manage trip documents (POD, consignment note, T1 transit, etc.). The trip sits in a navy band at the top (picker, route line, money); costs read as a feed of local amount → USD with a running total, the Balance tab shows a budget bar, and the spreadsheet import is folded away until it's wanted. A new cost starts in the currency of the trip's latest cost, else USD.
- **Billing** — raise invoices (50% on loading / 50% on delivery, delivery half gated on POD being in hand), record payments, track receivables ageing, cancel invoices.
- **Reports** — one truck's report for a period, readable without an accounting background: a headline and a few plain sentences worked out from the figures, a bar showing where each dollar of revenue went, every cost with its share, the change against the previous period and against the fleet average, the last 12 months as a chart, figures per trip, per km (route distances are one way) and per day, every trip with its route, days taken and margin, checks for missing costs, revenue, litres or distances, how much of what it earned has been invoiced and collected, and a payback tracker ("Has this truck paid for itself?"). Tabs switch to all trucks, routes or customers side by side over the same period. It prints in English or French as a one-page summary for the truck's owner, in full with every trip and cost, or in full with each trip's ledger; all trucks, routes and customers print as landscape reports (the fleet report alone or followed by every truck's summary), and any of it downloads as an Excel workbook. Purchase, clearing and registration costs are the truck's investment and are kept out of its profit, so the report and the Overview agree; the payback shows how much of that investment has been earned back and, at the recent pace, about when the rest will be.
- **Admin** — master data (customers, trucks, drivers, routes with border paths, rate cards, FX rates), team management via email invites, and the same audit-trailed record-override capability as Board.
- **Organizations** (platform-admin only) — create new, fully isolated organizations and invite their first owner in one step; switch which organization you're currently viewing/editing via a header dropdown. See **Platform admins** below.

Roles are per-organization — owner, admin, ops, finance, viewer — and enforced server-side (`lib/auth/permissions.ts`), not just hidden in the UI.

## Structure

```
next-app/                     the application — see next-app/README.md for local dev setup
  app/(app)/                  authenticated pages: board, docket, billing, reports, admin, organizations
  app/api/                    server route handlers — the only code allowed to hold a service-role client
  app/login/, accept-invite/, forgot-password/, reset-password/   public auth pages
  lib/auth/                   getAuthedOrgContext (per-org), getAuthedPlatformAdmin (cross-org), permissions.ts
  lib/components/             shared client components (Nav, ThemeToggle, OrganizationsPicker, Loading)
  supabase/migrations/        tracked schema history — applied to staging, then production, explicitly
  supabase/seed.sql           staging-only reference data, deliberately not in migrations/
index.html, vendor/, archives/   the pre-Next.js single-file app — legacy, see below
```

## Environments

Two separate Supabase projects — **staging** and **production** — that never share data. A schema change is written once as a migration and applied to both explicitly, one at a time (`supabase link --project-ref <ref>` then `supabase db push --linked`); nothing auto-syncs between them.

Vercel deploys a Preview on every push. `safi-tms-staging.vercel.app` is a stable alias kept pointed at whichever preview is current, so there's always one URL to test against while iterating. Production is whatever's on `main`. Supabase Auth's Site URL and Redirect URLs (production project) must include `https://safitms.com`, or password-reset emails send people to the wrong address.

## Roles & permissions

| Capability | Roles |
|---|---|
| Manage trips (create/advance/log border events/costs) | owner, admin, ops |
| Manage billing (raise invoices, record payments) | owner, admin, finance |
| Edit fleet data (trucks, drivers, routes) | owner, admin, ops |
| Edit commercial data (customers, rate cards, FX rates) | owner, admin, finance |
| Manage team (invite/remove members) | owner, admin |
| Override an already-recorded trip/ledger entry | owner, admin |
| Cross-organization access (create orgs, switch active org) | platform admins only — separate from the table above |

### Platform admins

A tier above the per-org role model, for the handful of people who need to see across every organization rather than just their own. Backed by a `platform_admins` table with exactly one RLS policy (`select using (user_id = auth.uid())`) and **no insert/update/delete policy at all** — nothing in the app can grant this access. It is only ever granted by running SQL directly against a project:

```sql
insert into platform_admins (user_id) select id from auth.users where email = '...';
```

A platform admin with an organization selected (via the header dropdown) is resolved with a synthetic `owner` role for that org, reusing every existing permission check as-is — every page works against whichever org is currently selected, completely unmodified.

## Database

Schema, RLS policies, and Postgres functions are tracked as migrations in `next-app/supabase/migrations/` and applied via the Supabase CLI — there is no schema drift between what's in the repo and what's live. Notable pitfalls documented inline in the migrations themselves:

- `CREATE OR REPLACE FUNCTION` does not replace a function whose **argument count** changes — Postgres creates a second overload instead, which shows up as a `PGRST203` ambiguous-function error. `DROP FUNCTION IF EXISTS <old signature>` first whenever a function gains or loses a parameter.
- A PL/pgSQL function declared `RETURNS TABLE (id uuid, ...)` puts `id` in scope as a variable for the whole function body — any *unqualified* `id` (or other shared column name) in the function's own SQL collides with it and raises "column reference is ambiguous". Every such reference needs a table alias.
- **Calendar dates are the company's, not UTC.** Each organization has a `time_zone` (e.g. `Africa/Lusaka`, set on the Organizations page). `CURRENT_DATE`, `timestamptz::date` and `toISOString().slice(0, 10)` all give the UTC date, which is still "yesterday" for the first hours of an African day. Instead:
  - in SQL functions, use `org_today(org_id)`; in views, join `organizations` and use `(now() AT TIME ZONE o.time_zone)::date` (views run as the caller, who can't run `org_today`). See `trip_board` and `invoice_ar`.
  - on the server, use `today(ctx.timeZone)` / `dayIn(ctx.timeZone)(timestamp)` from `lib/format.ts`; in the browser, the same with `useCompanyTimeZone()`.
  - Durations (border waits, "delivered 3 days ago") are elapsed time and need no zone.

### Security notes

- RLS is enabled on every table, but the real security boundary in the Next.js app is server-side: `getAuthedOrgContext()` resolves the caller's `org_id` and role, and every route filters by it explicitly — RLS is defense-in-depth, not the primary gate.
- The anon key ships to every browser, so anything it (or a signed-in user's own session) can reach through the Data API is public. The app only uses a user's session to read their own membership at sign-in; everything else goes through the service role. Keep it that way:
  - **Every new function** needs `revoke execute on function … from public, anon, authenticated;` and `grant execute on function … to service_role;` in its migration — Postgres grants `EXECUTE` to `PUBLIC` by default, and the RPC functions trust the `p_org` they're passed. `current_org_ids()` is the one exception (RLS calls it for signed-in users). See `20261113130000_lock_down_public_key.sql`.
  - **Every new view** needs `with (security_invoker = on)`, or it reads as its owner and skips RLS for everyone; revoke `select` from `anon` as well.
- The service-role client is only ever obtained through `getAuthedOrgContext()` or `getAuthedPlatformAdmin()` (`lib/auth/`). Nothing else should import `lib/supabase/admin.ts` directly — a route handler that did would have no guarantee an org or platform-admin check ever ran.
- Platform-admin access has no in-app grant path at all, by design (see above).

## Legacy `index.html` app

The original single-file, client-side app that this Next.js app replaced has been removed from the repo and its GitHub Pages deployment decommissioned (commit `284101a`). Nothing outside the Next.js server calls the database functions any more, which is what let `20261113130000_lock_down_public_key.sql` restrict them to the service role.

## Known gaps / roadmap

- **No automated tests** — FX conversion, invoice-splitting, margin, and breakeven-projection logic have zero test coverage.
- **Safi's letterhead needs checking** — each company now keeps its own (Admin → Company). Safi's was carried over from the old `lib/company.ts` as it printed, including its address, phone and email, which were never confirmed as real; its bank details were placeholders and weren't carried over, so Safi's invoices print without "Remit to" until they're entered.
- **No cross-org audit trail** — creating an organization or switching a platform admin's active org isn't logged anywhere beyond Supabase's own request logs, unlike the field-level audit log that already covers trip/ledger overrides.
