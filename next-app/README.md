# Safi TMS — Next.js app

The application (Next.js App Router, TypeScript). All database/storage access goes through server-side API routes using a Supabase `service_role` key — the browser never talks to Supabase directly. This replaced an earlier `index.html` app that did talk to Supabase directly from the browser with the anon key; see the repo root's `README.md` for the overall project, environments, and security notes.

## Local development

```bash
npm install
npm run dev
```

Needs `.env.local` (gitignored — copy `.env.example` and fill in real values):

- `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` — safe to be public, used for auth only.
- `SUPABASE_SERVICE_ROLE_KEY` — **not** safe to be public. Bypasses RLS on every table. Only ever obtained through `lib/auth/getAuthedOrgContext.ts`, `lib/auth/getAuthedPlatformAdmin.ts`, `lib/auth/getAuthedApiKey.ts`, or `lib/auth/getAuthedCron.ts` — never import `lib/supabase/admin.ts` directly from a route handler. The one exception is `lib/demoRequests/createDemoRequest.ts`, which uses it internally to record a landing-page demo request and never hands the client back (see [Landing page](#landing-page)).
- `RESEND_API_KEY` / `DEMO_REQUEST_FROM` — demo-request notification emails (see [Landing page](#landing-page)); optional, nothing breaks without them.
- `CRON_SECRET` — **not** safe to be public. Gates `/api/cron/fx-rates` (see [Automated FX rates](#automated-fx-rates) below). Only needed locally if you want to call that route yourself.
- `ANTHROPIC_API_KEY` — **not** safe to be public. Powers the Estimator page's AI cost insights (see below). A real, ongoing per-call cost, not a one-time setup. Leave unset in any environment where that's not wanted yet — the feature just reports itself as unconfigured rather than failing the page.

Points at the **staging** Supabase project during development, not production — see `supabase/seed.sql` for the reference data it's seeded with, and the repo root README's security notes before touching RLS or views.

## Structure

- `app/page.tsx` + `app/_landing/` — the public landing page at `/` (see [Landing page](#landing-page)); signed-in users are redirected straight to `/overview`.
- `app/login/`, `app/accept-invite/`, `app/forgot-password/`, `app/reset-password/` — public auth pages (client components, anon key), all framed by `lib/components/AuthShell.tsx` so each links back to the landing page.
- `app/(app)/` — everything behind the auth gate: `layout.tsx` resolves the caller's org (or platform-admin status) server-side via `getAuthedOrgContext()` and either renders the app shell, an organization picker (platform admin with no org selected), or redirects to `/login`. Pages: `overview` (the home page after sign-in), `board`, `docket`, `billing`, `cashbook`, `reports`, `estimates`, `admin`, `organizations` and `demo-requests` (both platform-admin only).
- `app/api/` — REST route handlers. Every one starts with `getAuthedOrgContext()` (org-scoped, session cookie), `getAuthedPlatformAdmin()` (cross-org: `api/platform/organizations`), `getAuthedApiKey()` (org-scoped, Bearer token: `api/agent/*`), or `getAuthedCron()` (shared-secret, Vercel Cron: `api/cron/*`) — the only exception is the public `api/demo-requests` (see [Landing page](#landing-page)) — checks a permission set from `lib/auth/permissions.ts` for anything mutating, and filters every query by the resolved `org_id`.
- `lib/supabase/` — `client.ts` (browser, anon key), `server.ts` (SSR, anon key, request-bound cookies), `admin.ts` (service-role factory — internal only, see above).
- `lib/auth/` — `getAuthedOrgContext.ts` (the per-request security choke point every org-scoped route starts with), `getAuthedPlatformAdmin.ts` (the equivalent for cross-org actions), `getAuthedApiKey.ts` (the equivalent for API-key-authenticated agent routes — see [Agent API](#agent-api) below), `getAuthedCron.ts` (the equivalent for Vercel Cron routes — see [Automated FX rates](#automated-fx-rates) below), `platformAdmin.ts` (shared platform-admin check), `permissions.ts` (the role permission matrix).
- `lib/components/` — shared client components: `Nav.tsx` (the left sidebar: company and platform-admin org switcher at the top, pages in groups with live counts, account, dark mode, sign out and collapse at the bottom; full width from 1280px, an icon strip from 900 to 1279px or when collapsed (remembered in `localStorage` as `safi:nav` and applied before paint by the root layout's inline script), and a slide-in menu from a top bar on phones), `NavIcons.tsx` (its line icons), `bandFigs.tsx` (band figures that carry a change against another period, shared by the Overview and the truck report), `MonthlyChart.tsx` (revenue beside costs month by month, as bars or a table), `PageBand.tsx` (the navy header every page opens with, after the landing page: a kicker naming the page, a headline, a line of context, the page's main action on the right, then its key figures in a row — plain read-outs, or filters/shortcuts with `onClick` — and optional tabs along the bottom edge; the figures fit the band's width, not the window's, through a CSS container query), `ThemeToggle.tsx` (light/dark mode), `OrganizationsPicker.tsx`, `Bootstrap.tsx` (the company's working data from `/api/bootstrap`, loaded once for the signed-in app and shared by every page and the sidebar: a page opened shows what's loaded at once and looks again in the background when it's over 15 seconds old, with a thin line along the top of the window meanwhile; a save calls `refresh()`, which updates every page and the sidebar's counts together; coming back to the tab after a minute looks again; two asks at once share one request; kept in memory only), `Loading.tsx` (how pages look while they load: on a first load the page's band and placeholders shaped like its figures and panels, shown only after a quarter of a second so quick loads never flash, with a slow-connection message and Try again after 8 seconds; content being reloaded, such as a report for another period, stays on screen faded and out of reach while `PageBand`'s `busy` line runs along the band).
- `proxy.ts` — refreshes the Supabase session cookie on every request (this is `middleware.ts` under Next.js 16's new naming — see `AGENTS.md`).
- `supabase/` — CLI-linked project: `migrations/` (applied to both staging and production, in order, explicitly — never auto-synced), `seed.sql` (staging-only reference data, deliberately **not** in `migrations/`).

## Agent API

`app/api/agent/*` lets an external agent (or script) query the Trip Cost Estimator programmatically instead of a human clicking through `/estimates`. It is deliberately **read-only** — nothing under `/api/agent/` can create or modify a trip, cost, or invoice, so a leaked key can't do anything destructive.

**Auth**: `Authorization: Bearer <key>` header, where `<key>` is issued from Admin → API keys (`CAN_MANAGE_TEAM` only). The raw key is shown exactly once at creation — only its hash is stored — and can be revoked at any time from the same screen. Keys are scoped to the organization that issued them; there is no cross-org access.

```bash
curl -H "Authorization: Bearer sk_..." https://<host>/api/agent/routes
curl -X POST -H "Authorization: Bearer sk_..." -H "Content-Type: application/json" \
  -d '{"routeId": "...", "tonnage": 28, "customerId": "..."}' \
  https://<host>/api/agent/estimate
```

- `GET /api/agent/routes` — lists the org's routes (`origin`, `destination`, `distanceKm`, `targetDays`, `defaultBorders`, `alternateBorderPaths`, and a `costTemplate` summary), so an agent can browse options before estimating.
- `POST /api/agent/estimate` — body `{ routeId, tonnage?, volumeCbm?, customerId?, commodity? }`. Computes the cost breakdown via the same `lib/estimates/estimateTripCost.ts` function the `/estimates` page itself uses (so the two can never disagree), and — if `customerId` has a rate card for that route valid today — an estimated revenue and margin. The card is chosen by `lib/rates/pickRateCard.ts`, the same rule the New trip form uses; pass `commodity` when the customer has a different rate per commodity. Returns 404 if the route doesn't belong to the caller's org.

Both return `401` for a missing/invalid/revoked key, and never touch `trips`, `trip_costs`, or `invoices`.

## AI cost insights

`GET /api/insights/routes/[id]` (session-authenticated, not the Agent API) powers an "Insights" panel on the Estimator page. For the selected route, it compares each cost-template line against what trips that actually ran on that route have averaged per category — the same `estimateTripCost()` math the page itself uses, reused rather than re-implemented — and surfaces categories with no template line at all. Claude (`claude-opus-5-5`, low effort) is given only those precomputed numbers and asked to write 1–4 short, concrete findings grounded in them; it's explicitly told never to invent a figure. The reply comes back as structured output validated against a Zod schema (`client.beta.messages.parse`), so there's no free text to parse, and `fallbacks: "default"` re-runs a request a safety classifier declines on Anthropic's recommended fallback model.

Degrades deliberately rather than erroring: fewer than 2 qualifying trips returns `insufficientData`, and a route with a template but no recorded costs at all (or vice versa) skips the Claude call entirely rather than spending one on an empty brief. Requires `ANTHROPIC_API_KEY`; without it — or if the call fails or is declined — the endpoint returns an error and the panel simply doesn't show, rather than claiming nothing stands out. It never blocks or delays the manual cost breakdown above it on the page.

## Automated FX rates

`GET /api/cron/fx-rates`, triggered by Vercel Cron every morning (`vercel.json`), keeps every org's `fx_rates` current without anyone having to remember the Admin → "Exchange rates" form. It refreshes **only** currencies an org already has at least one `fx_rates` row for — it never introduces a currency no one asked for — using the free, keyless [open.er-api.com](https://open.er-api.com) feed. Each run refreshes only currencies whose newest rate (automatic or manual) is 14+ days old, so rates still change roughly every two weeks — but a run Vercel fails to deliver (cron delivery is best-effort; the 2026-11-01 run never arrived) is made up the next day instead of leaving rates stale for another fortnight. Vercel's dashboard (or `vercel crons run /api/cron/fx-rates`) can trigger it by hand.

It always **inserts** a new row dated today (upserted only against today's own `(org_id, currency, effective_on)` key, same as the manual admin form) and never touches a past row — `trip_costs.fx_rate_to_usd` freezes whatever rate was on file at entry time, so history must never be rewritten.

These are official/interbank rates, which can diverge from real border-town cash rates (ZMW and CDF especially) — the manual admin form still works and always wins if someone enters a same-day rate after the cron ran.

**When a run is missed** (it happened again on 2026-11-18, and Vercel keeps Hobby logs for about an hour, so there's no telling why), people see it and can put it right themselves:

- **Admin → Exchange rates** opens with a status: how old the rates are and when the next update is due; "due today" with the hour the job runs, in company time; or, once that hour has passed with the rate still old, a warning that names the late currencies and says that costs entered now convert at the old rate. Each rate in use shows its age, plus a *late* tag.
- **Get today's rates** (owner, admin, finance — the roles that can edit rates) calls `POST /api/admin/fx-rates/refresh`. That does what the cron does, for the signed-in org only, on demand: every currency it tracks gets a row dated today (company time) whether due or not, sourced `open.er-api.com (on request)`. A currency already dated today is left alone, so a same-day manual rate is never overwritten. If the feed fails, the page says why (`lib/fx/feed.ts` turns HTTP errors, error answers and timeouts into words). It also names any currency the feed doesn't cover, so that one can be entered by hand.
- `Nav.tsx`'s banner at the top of every other page, and the amber count on Admin in the sidebar, use the same rule (`fxStatus` in `lib/fx/schedule.ts`), so they appear only once a run has actually been missed, not on the morning a rate falls due. New rates (by the button or the form) refresh the shared data (`lib/components/Bootstrap.tsx`), so the sidebar updates without a page reload.

The 14 days, the run hour and the late rule live in `lib/fx/schedule.ts`, shared by the cron and the page, so what the page promises is what the job does.

**Auth**: `CRON_SECRET` env var — Vercel sends it automatically as `Authorization: Bearer <value>` on every cron invocation once it's set in the project's environment variables.

## Landing page

`/` is a public, bilingual (EN/FR) landing page for signed-out visitors, styled entirely with the app's own tokens and component classes so it follows the same light/dark toggle. Copy lives in `app/_landing/copy.ts` — both languages share one typed shape, so a key missing from either fails the build. The language comes from `?lang=fr|en` in the link (the sitemap's French version of the page is `/?lang=fr`), else the `safi_lang` cookie (set by the EN/FR toggle), else the browser's `Accept-Language`, else English.

The product previews (`app/_landing/previews.tsx`) are pictures of the real screens built from the app's own component classes, with illustrative data. They stay in English in both languages, because the signed-in screens are English-only; keep their wording in step with the screens they show when those change. The hero's trip plays forward once when it scrolls into view, sections fade in as they're reached, and a "Request a demo" bar follows phone visitors until the form is on screen; with reduced motion the trip shows its last step and nothing is hidden.

**Share card**: `app/opengraph-image.tsx` renders the image shown when a safitms.com link is shared (WhatsApp, LinkedIn, email), once at build time, from the static Manrope files in `assets/fonts` (the generator can't read the woff2 files `next/font` serves). `metadataBase` in `app/layout.tsx` points share links at `https://safitms.com`.

**Demo requests**: the page's form posts to the public `POST /api/demo-requests`, which validates input, drops honeypot submissions silently, and allows at most 5 requests per IP per hour (IPs are stored only as a SHA-256 hash). Rows land in `demo_requests` — the platform operator's own sales leads, not tenant data, so there is no `org_id`; RLS is on with no policies and anon/authenticated grants are revoked, so the public anon key can't touch the table directly. Platform admins see them at `/demo-requests` (`GET /api/platform/demo-requests`).

**Notification email**: after each saved request, `lib/demoRequests/notifyDemoRequest.ts` emails every platform admin through [Resend](https://resend.com), with Reply-To set to the requester. It runs in `after()`, so the visitor never waits on it, and a failure is only logged. It's off until `RESEND_API_KEY` is set. Without `DEMO_REQUEST_FROM` it sends from Resend's test sender, which only delivers to the Resend account's own address — verify a domain in Resend and set `DEMO_REQUEST_FROM` to reach every admin.

## Public route quotes

A company can have a public quote page at **safitms.com/q/&lt;slug&gt;**, listing the routes it publishes, each with a "from" price per truck (or "on request"), how long the route usually takes and the usual time at each border; **/q/&lt;slug&gt;/&lt;route&gt;** adds a quote request form (`app/q`, English and French: `?lang=fr` in a link wins, then the visitor's choice on the landing page, then the browser). Safi is the first company with one (`organizations.quote_slug = 'safi-transport'`, set in `20261215100000_public_route_quotes.sql`); another company gets one when the platform operator sets its `quote_slug`.

- **What's public** comes from `lib/quotes/public.ts`, which reads with the service role (nobody signs in to see it) and returns only the company's name and printed contact details (Admin → Company), the routes in `published_routes` with `shown`, and time figures from its own trips over the last year (`lib/quotes/stats.ts`): days from loading to delivery as the middle half of delivered trips ("usually 12–14 days"), and the median wait from arrival to clearance at each border, each shown only once 5 trips or crossings stand behind it. Never a rate card, a cost, a customer, a driver or a single trip. A price past its `valid_until` shows "on request". Pages are cached for 15 minutes; saving the settings refreshes them at once (`revalidateTag`).
- **Requests**: the form posts to the public `POST /api/quote-requests` (honeypot, at most 5 an hour from one address stored as a hash, like demo requests), which records a `quote_requests` row numbered QR-0001… per company, keeping the route and the price shown at the time, and emails the company's owners and admins (`lib/quotes/notify.ts`, Resend; `QUOTE_REQUEST_FROM` else `DEMO_REQUEST_FROM` as the sender).
- **In the app**, **Quote requests** (sidebar, with the count of new ones; owner, admin, finance and ops, `CAN_SEE_QUOTE_REQUESTS`) lists them with their details. **Make an estimate** opens the Estimator with the route and weight filled in (`/estimates?route=&tonnage=`), **Reply on WhatsApp** opens a chat with the shipper, and each request moves new → quoted → won or lost. The **Published routes** tab (owner, admin and finance) switches the page on and sets, per route, whether it's listed, its "from" price and how long that holds, beside what the route's trips were billed over the last year, which is only for them.
- **Shared links** show a picture of the page (`app/q/card.tsx`: the company and its routes, or one route with its "from" price, usual time and borders), drawn per page by `opengraph-image.tsx` beside each page.
- **Visits** are counted in `quote_page_views`: per company, page and day, only counts. `app/q/ViewCounter.tsx` sends one from a browser once a page a day (`POST /api/quote-views`, which ignores signed-in people, the company's own team), so link previews and most bots don't count. Quote requests shows the last 30 days: in all, the company page and each route.
- `published_routes`, `quote_requests` and `quote_page_views` have RLS on with no policies and no grants to the public or signed-in keys; only the server reaches them. `app/sitemap.ts` lists the landing page and every live quote page and route for search engines; `app/robots.ts` points to it.

## Overview

`/overview` is the home page after sign-in. Its figures come from `lib/dashboard/summary.ts` (pure functions over `/api/bootstrap`'s data): this month so far against the same days of last month, trips by stage (each linking to the matching Board filter via `/board?filter=`), trips needing attention (late, waiting at a border 24h+, delivered 3+ days without POD, on the road with no costs, documents still pending after delivery — each linking to `/board?trip=`), what Billing can invoice now, and receivables by age with the customers who owe most. Revenue and costs land in the month a trip loaded, the same rule as truck reports. Owner/admin/finance (`CAN_SEE_FINANCE_OVERVIEW`) see the money sections; cash collected comes from `GET /api/dashboard/collections`, which converts each payment at the rate on file the day it arrived. Operations and viewers see the operational figures only.

## Billing

`/billing` has three tabs, each opening its work in a pop-up (`app/(app)/billing/dialog.tsx`, Admin's `.rec-dialog`, wider):

- **To invoice** (`to-invoice.tsx`): one list for per-trip stages and monthly / bi-weekly periods, worked out by `lib/billing/work.ts` from `/api/bootstrap`'s `billable` and `periodic` — *Ready now*, *Waiting on POD* (delivered trips only; *Add POD* opens `/docket?trip=…&tab=docs`) and *Coming up*. Tick several or press Raise: the pop-up shows each invoice as it will print (built from the data before it exists), with its issue date, and raises them one after another through `POST /api/invoices/raise` and `/api/invoices/period`. A trip's stages stay in order: a later one can't go without the earlier ones.
- **Invoices** (`invoices.tsx`): `invoice_ar` with an ageing bar you click to filter, status chips, a search that also finds a trip's plate, alias and driver, and an order. A row opens the invoice beside its payments: print in English or French, record or remove a payment, cancel.
- **Customers** (`customers.tsx`): what each owes and how much is late (`GET /api/billing/customers` adds their last payment and whose each unpaid invoice is, since `invoice_ar` names the customer but has no id), and a statement — balance brought forward, every invoice and payment with a running balance (or unpaid invoices only), and what's owed by how late as at its end date — from `GET /api/billing/statement`, printed in English or French.

**Extra charges** (`trip_charges`, migration `20261218100000_extra_charges.sql`): costs and detention not in the agreed freight, passed back to the customer. Recorded on the trip's Cost docket (*Extra charges* tab, `app/(app)/docket/charges.tsx`; `POST/PATCH/DELETE /api/trip-charges`), by owners, admins, operations and finance (`CAN_RECORD_CHARGES`), either on their own (quantity × rate) or passing on one of the trip's costs. Each waits for the customer's OK (`agreed_at`, with their reference), shown under To invoice → *Waiting for the customer's OK*; once agreed it's ready: an **Extra charges** invoice for the trip (`raise_charges_invoice`, `POST /api/invoices/charges`), or for a customer billed by period, in USD, on their period's invoice (`raise_period_invoice`'s `p_charges`). Their invoice lines carry `charge_id` and no `trip_id`, so the freight's own totals and payment schedules are untouched; `invoice_ar` names the trip through the charge. Cancelling the invoice frees them to be invoiced again. Once agreed they count as earned (`trip_board.extras_usd`, in USD at the rate on file on the charge's day, `20261220100000_extras_earned.sql`): the trip's margin, the Overview, truck and fleet reports and the Excel files add them to the freight (`earnedUsd()` in `lib/format.ts`), and payments on their invoices count towards the trip's invoiced and collected (`lib/reports/collections.ts`). `revenue_usd` stays the freight alone.

Links: `/billing?trip=` opens what can be raised for a trip, `?customer=` a customer's period, `?invoice=` an invoice, `?tab=invoices|customers` a tab. The printed invoice and its on-screen preview are the same component (`document.tsx`).

## Company letterhead

Every printout — invoices, truck reports, trip ledgers, cashbook statements and estimates — is headed by the signed-in company's own letterhead (`<Letterhead />` in `lib/components/Company.tsx`). Its details live on the organization (`legal_name`, `registration_no`, `tax_id`, `address`, `contact_phone`, `contact_email`, `bank_details`; migration `20261125100000_company_letterhead.sql`) and are edited by owners and admins in **Admin → Company**, which shows the top of an invoice as it will print while they type (`PATCH /api/admin/company`). Registration and tax lines are stored as they should print, label included, since the label differs by country (PACRA, BRELA, RCCM; TPIN, TIN, NIF). Empty fields are left off; the name falls back to the organization's. Bank details print under "Remit to" on invoices only, and when they're empty the invoice leaves that part out and the Billing screen says so.

`app/(app)/layout.tsx` reads these once per page load and hands them down with `<CompanyProvider>`, so print sheets (portalled into `<body>`) get them through context; a save in Admin calls `router.refresh()` so the next printout has them.

When printing, the whole screen page (`.app-body`, not just `.wrap`) is hidden. Its full-viewport `min-height` otherwise put a blank page ahead of every printout.

## Trailers

Trailers move between trucks, so each trip records its own (`trips.trailer_reg`, migration `20261126100000_trip_trailer.sql`); the truck's plate in Admin → Fleet is only its **current** trailer.

- **Start loading** on the Board asks which trailer is going, filled in with the truck's current one. Whoever starts loading confirms or changes it (`/api/trips/[id]/advance`, `trailerReg`). A different trailer is saved on the trip and becomes the truck's current trailer, so the next trip starts from it.
- The `trips_capture_trailer` trigger is the backstop. A trip that starts loading by another path, or is inserted already loaded (the demo company's rebuild), takes its truck's current trailer when none is given.
- **Edit trip** (owners, admins) corrects it once the trip has loaded. Moving a loaded trip to another truck takes that truck's trailer, unless the same edit names one (`/api/trips/[id]`), and it shows in the trip's history.
- Trips that loaded before 26 Nov 2026 have none recorded ("Not recorded"), since the truck's trailer today would only be a guess. The demo company's trips were filled in.
- Plates are stored trimmed and in capitals. The trip's trailer prints on its ledger, under the truck, and the Board's search finds trips by it.

`trip_board` also carries the route's `origin` and `destination` for the printed reports' "From → To".

## Cost docket views

The trip's costs list four ways, the choice remembered in the browser: **Latest first** (every cost and allocation as logged), **By day** (each day's costs and total, oldest first), **By category** (each type of cost with its total and share of the trip, the biggest first; fuel adds its litres and the average price per litre, over the costs that logged litres: `costsByCategory`) and **By route** (`lib/trips/legs.ts`): each stretch of road between borders, the time at each border and the drive back empty, in route order, with when the truck was there and each one's total, e.g. *Dar es Salaam → Tunduma · At Tunduma / Nakonde · Nakonde → Kasumbalesa · At Kasumbalesa · Kasumbalesa → Lubumbashi · Driving back empty*. A cost goes, in order: to the drive back when logged as an empty return; to the border, loading point or destination its location names (either side of a border counts, and a place that names two of them is decided by date); otherwise by its date against the border arrivals and clearances in the trip's history, where on the day a truck reaches or clears a border, border fees, clearing, duty and permits count as at the border and anything else as on the road. What can't be placed (no border times logged where they'd be needed) is listed as not placed. Nothing is stored: the grouping is worked out each time, so correcting a border time on the Board or a cost's location moves the cost. **Print ledger** prints the costs the way they're shown: as logged, under each day with its subtotal, under each type after a *By category* summary (each type, how many costs, USD and share), or under each stretch of road with its subtotal after an *Along the route* summary (each stretch, when, how many costs, USD and share), in English or French (`TripLedgerBody`'s `group`). The truck report's ledger pages print as logged.

### From past trips

The Docket's third side tab recalls an earlier trip's costs on the same road -- the same route through the same border crossing (`trip_board.borders`, in order) -- to change and add to this trip (`app/(app)/docket/recall.tsx`, `lib/trips/recall.ts`, `GET /api/trips/[id]/recall`). It offers the six most recent such trips with costs, newest first, and lists the chosen one's costs by stretch of road. Each cost can be unticked or changed first (amount, currency, date, place, description, who paid, litres, empty return). Dates move to the same day of this trip's journey (day 4 then, day 4 now), never past today. A cost this trip already has (same kind at the same place) is flagged and left unticked. Beside each is what it usually comes to on the road: the middle amount and range, in the currency paid, over the trips that paid it, shown when at least two did. **Add** sends the ticked ones to `POST /api/trip-costs/batch`, which checks every line as a single cost is checked (litres x price, today's rate frozen on the cost, the cashbook account only from someone who can use the cashbook, and in the cost's own currency) and inserts them together, so one bad line stops the lot and is named. They're then ordinary costs; receipts aren't copied.

## Truck report

`/reports` is one truck's report for a period, written so it can be read without an accounting background. `GET /api/reports/trucks/[id]` returns the period's figures plus what they're compared with; the page and its printout only arrange them.

- **Period**: quick ranges on the company's calendar (`lib/reports/periods.ts`), each with a like-for-like comparison period (this month's first 17 days against last month's first 17). A link with `?from=&to=` opens as a custom range.
- **Profit** is revenue less trip costs less **owning costs** (truck costs other than buying the truck). Purchase, clearing and registration (`CAPITAL_CATEGORIES`, `lib/trucks/costs.ts`) are the investment, not a cost of the period, so they're left out here exactly as the Overview's profit per truck leaves them out; the two pages agree for the same truck and dates.
- **In short** (`lib/reports/summary.ts`): the headline and sentences are worked out by fixed rules from the report's own figures (nothing generated), beside one bar splitting each dollar of revenue into trip costs, owning costs and what was kept.
- **Comparisons**: the same truck over the comparison period, and the fleet's average for the same dates (trucks that are active or had trips or costs in them) with this truck's rank by profit.
- **Month by month**: the last 12 months, sharing `lib/components/MonthlyChart.tsx` with the Overview.
- **Payback** ("Has this truck paid for itself?"): money actually earned back since purchase against what the truck cost to buy. Depreciation (`NON_CASH_CATEGORIES`) is left out of it, since it restates the purchase price on paper; the projected date is a straight line from the last six full months, never the month in progress; and with no purchase cost logged it asks for one rather than guessing.
- **Per trip, per km, per day** (`lib/reports/detail.ts`): the average trip; revenue, costs and profit per km; km per litre; and the share of days the truck had a load on. Route distances (`routes.distance_km`) are **one way**, so a trip counts its route once, plus once more when it logged empty-return costs. km per litre only uses trips whose every fuel entry has its litres. A day "on a trip" runs from loading to delivery, both days included, counted once when trips overlap and taken from all the truck's trips (`spans`), not just those loaded in the period; driving back and waiting for a load count as days without one.
- **Trips** list every trip loaded in the period with its route, customer, distance, days taken (late ones marked against the route's target), revenue, costs and margin, newest first or least profit first. An open trip opens in the Cost docket; a closed one on the Board, because the docket lists open trips only.
- **Checks** say what to put right before relying on the figures: trips with no costs or no revenue, fuel logged without litres, routes with no distance, trips still on the road. Each names its trips.
- **Has it been paid?** splits what the period's trips earned into collected, invoiced and not due, overdue, and not invoiced yet; each trip row shows its own. A trip reaches invoices through their lines, and payments are recorded against the whole invoice, so each line takes its invoice's paid and overdue fractions (`lib/reports/collections.ts`): a half-paid invoice for two trips has collected half of each. Cancelled invoices count for nothing; other currencies convert at the rate on file the day the invoice was issued. These figures are visible to every role, like receivables in `/api/bootstrap`.

### Printing it

`app/(app)/reports/print-sheet.tsx`, in English or French. **Print** in the band picks how much:

- **Summary**: one page for the truck's owner: the truck (fleet no., plate, current trailer, make), what it earned, cost, made and collected, In short, where the money went, per trip / km / day, and its payback. It always fits one page: it's measured at the paper's width before the print dialog opens and scaled down if it runs over. What makes the figures incomplete (trips with no costs or revenue, trips still on the road, invoices with no exchange rate) is said under In short, since the summary goes out without the notes.
- **Full** (the default): that page, then every trip (From → To, customer, the trailer that went, days, km, earned, costs, left, paid) with totals, every cost by type, owning costs by type with depreciation on one line, and the checks naming their trips.
- **Full + trip ledgers**: each trip's ledger after that, from its own page (`TripLedgerBody` with `slim`, one header line instead of the letterhead). The ledgers are fetched only when printing, so choosing it doesn't reload the page.

**All trucks**, **Routes** and **Customers** print too, each on A4 landscape (`app/(app)/reports/compare-sheet.tsx`), under the screen's own sentences (`truckWords`, `routeWords`, `customerWords`, in English or French). Routes gives each route's two ends their own columns. All trucks offers two depths:

- **Fleet report**: A4 landscape, every truck with its plate and current trailer, trips, km, earned, costs, profit, days with a load, collected and overdue, and the fleet's total, under the same sentences (`truckWords`), cautions and a profit bar for each truck (the best six and last four of a fleet over ten).
- **Fleet pack**: that, then each truck's summary page, the very same `SummaryPage` its own report prints. It fetches the fleet again along with every truck's report (four at a time) so its pages agree; if one can't be fetched nothing prints, rather than a pack with a truck missing. Trucks with nothing in the period have no page, and the fleet page names them. It shows every truck, so it isn't for someone who owns only some.

The pack mixes landscape and portrait with CSS named pages, one per truck so each footer names its own. In print everything in the body but `#sheet` is hidden: anything left, however empty, would take a portrait page of its own ahead of the landscape one.

### Excel

**Excel** on any tab of Reports downloads the period as a workbook (`GET /api/reports/export`, `lib/reports/workbook.ts`), English or French with the EN/FR choice:

- **Trucks**, **Routes** and **Customers**: the side-by-side figures, from the same code as the screen (`loadCompare` in `lib/reports/compare.ts`, which `GET /api/reports/compare` also uses). Profit, left over, not invoiced and unpaid are formulas on each row, and the total row sums the column, so a figure corrected in the sheet carries through.
- **Trips**: every trip loaded in the period, with its truck, trailer, driver, customer, route ends, km, days, earned, costs, invoiced, collected and overdue.
- **Truck costs**: every truck cost in the period, buying the truck and book entries marked rather than left out.

From the One truck tab it's the same workbook for that truck alone, opening with a **Summary** sheet: its report page as numbers (`loadTruckReport` in `lib/reports/truckReport.ts`, the same function behind `GET /api/reports/trucks/[id]`) -- the result with profit as a formula, the average trip, each km, fuel, days with a load, trip and owning costs by type with SUM totals and shares of what was earned, and the payback. The Trips sheet of either workbook also carries each trip's fuel (USD and litres) and what driving back empty cost. The one-truck workbook also has a **Trip ledgers** sheet: each trip's ledger as it prints -- a heading with its details, every cost in the order it was paid (with where on the route the Cost docket's By route view places it, from `costsByLeg` over the trip's history), its total, revenue and margin, then any funds allocated and what's left from them. The trip number is on every row, so filtering column A leaves one trip's ledger. The file has no cached results for its formulas, so Excel, Numbers and Google Sheets work them out on opening; a quick preview (in mail or a file browser) can show those cells empty.

The sentences and checks are the screen's own (`plainWords`, `dataChecks`), which take a language; change a rule once and both follow. Whole dollars on the first page, cents in the detail, losses in parentheses. Page 1 shows the three largest costs of each kind and folds the rest into one line; the detail lists them all. Dates print as people write them (`printDate`, `printSpan`, `printMonth` in `lib/print/translations.ts`). The footer (company, truck, period, "Page 2 of 5") uses `@page` margin boxes, which Chrome and Edge print; other browsers leave it off.

### Side by side

Tabs in the band switch from one truck to **All trucks**, **Routes** or **Customers**, over the same period (`?view=trucks|routes|customers` links straight to one). `GET /api/reports/compare` returns all three at once, using the truck report's rules, so a truck's row and its own report agree. Each view opens with plain sentences (`lib/reports/compareWords.ts`) and bars for its key figure, then a table sorted by clicking its headings with a total row:

- **All trucks**: trips, revenue, trip and owning costs, profit, profit per km, days with a load, collected and overdue. A row opens that truck's report.
- **Routes**: trips and trucks, revenue, trip costs, what was left over (in total and per trip), average days against the route's target, late trips, collected. Owning costs belong to trucks, so routes show what's left after trip costs only.
- **Customers**: revenue and its share of the total, trip costs, left over, not invoiced, invoiced, collected, unpaid and overdue.

### Driver salaries

A driver's salary is an **owning cost** of the truck they drive: it's paid whether the truck is on the road or waiting for a load, so it sits with insurance and licences, not on any one trip (a trip's driver allowance stays a trip cost, and a driver advance for trip expenses stays on the trip). It's a truck cost of type `driver_salary` naming the driver (`truck_costs.driver_id`) and the month it pays for (`salary_month`, the 1st), dated the day it was paid so the cashbook statement matches the bank. Salaries are paid at the end of the month, so both forms start the date at the month's last day (or today, while that hasn't come) and a month's salaries count in that month; from the 20th the screen opens on the current month, before that on the last one.

Only owners, admins and finance see salaries (`CAN_SEE_SALARIES`). Everyone else's truck report and All trucks leave them out entirely -- with one driver per truck, a truck's owning costs would otherwise give the salary away -- so their owning costs and profit exclude salaries, and the screen, printouts and Excel say so (`salariesHidden`). The table itself has no read policy for signed-in users, so salaries are only reachable through these routes.

**All trucks → Driver salaries** (owner, admin, finance; `app/(app)/reports/salaries.tsx`, `GET/POST /api/truck-costs/salaries`) suggests a month's salaries truck by truck from that month's trips (`lib/trucks/salaries.ts`): each day a trip was on the road counts for its truck and driver; a driver switched to another truck during the month has the salary split between the trucks by days on each one's trips; a truck with no trips keeps its driver if they're still with it. Amounts start from each driver's last salary (every truck's share added up), lines already recorded for the month are flagged and left unticked, and the lines ticked go in together, with a "Paid from" account per currency like any truck cost. One salary can also be added from a truck's report (**+ Add truck cost → Driver salary**). With an account chosen it's on that account's statement and in the monthly summary under *Truck costs · Driver salary*, so salaries recorded here aren't entered again under *Salaries & wages*.

## Company cashbook

`/cashbook` records the company's own money: bank accounts, mobile money wallets and cash boxes (`cash_accounts`, any currency the app has a rate for), each opening with its balance on a chosen date (1 Nov 2026 by default), plus every movement in or out (`cash_transactions`). Transfers between two of the company's accounts are written as a pair sharing a `transfer_id`, so they're only ever created or deleted whole; across currencies both the amount sent and the amount received are entered as they actually happened. Each entry freezes the rate on file at entry, like trip costs, for later USD reporting.

Statements (`lib/cashbook/statement.ts`, shared by the page and its English/French printout) show money in as the debit side and money out as the credit side, with the balance brought forward to the period's first day. Account balances come from the `cash_account_balances` view, so they stay correct past the API's 1,000-row read limit.

Unlike the rest of the app, **viewing** is restricted too: only owner, admin and finance (`CAN_USE_CASHBOOK`), on every `/api/cashbook` route. The cash tables and views are revoked from `anon` and `authenticated` as well, so organization isolation alone can't expose them through the public API.

**TMS records in the cashbook** (phase 2). Money that already passes through the app lands in the cashbook without being typed twice:

| Record | Cashbook | Field on the form |
|---|---|---|
| Invoice payment (Billing) | money in | Received into |
| Trip cost paid by Office, Agent or Card (Docket) | money out | Paid from |
| Trip allocation (Docket → Balance) | money out | Paid from |
| Truck cost other than depreciation (Reports) | money out | Paid from |

A driver-float cost never goes in an account (that money left when it was allocated), and depreciation isn't money leaving anywhere. Each of the four tables has `cash_account_id` and, only when the account is in another currency, `cash_amount` (what actually went through the account). The records stay where they are; the `cash_entries` view unions them with manual entries, and `cash_account_balances` and every statement read it, so correcting a cost in the Docket also corrects the cashbook.

The `cash_link_guard` trigger keeps links valid whichever route writes them: same company, open account, dated on or after the account's opening date, an account-currency amount when currencies differ. Setting a link that doesn't fit is refused with a message the user sees; an edit elsewhere that stops a link fitting (paid by changed to the driver float, currency changed, the amount changed on a cross-currency link) sends the record back to **To place** instead of failing.

The account field (`lib/components/CashAccountField.tsx`) only shows for cashbook roles and remembers each person's last account per currency; records from anyone else, "decide later", the bulk cost import, and everything dated since the first account opened but entered before these links existed wait in the Cashbook's **To place** list (`/api/cashbook/links`), where finance ticks them and picks the account (several at once in the account's currency, or one at a time with the amount when it's in another). A placed record can be taken back out of a statement onto To place; it's only deleted where it was entered. Statement lines and their English/French printout are described by `lib/cashbook/describe.ts`.

**Monthly summary and Excel export** (phase 3). The Cashbook's *Monthly summary* view shows money in against money out by category, month by month, across every account in USD (`lib/cashbook/summary.ts`, `GET /api/cashbook/summary?from=YYYY-MM&to=YYYY-MM`). Each line counts at the rate locked onto it when it was entered; a customer payment in another currency has no locked rate, so it converts at the rate on file the day it arrived (the Overview's rule). Transfers between the company's own accounts are left out, and trip and truck costs are split by cost category. `GET /api/cashbook/export?from=&to=&lang=en|fr` returns the same months as an .xlsx workbook (`lib/cashbook/workbook.ts`, written with `write-excel-file`): *Summary*, *Entries* (every line of every account, with USD and whether it's reconciled) and *Accounts* (balances at the start and end of the period, and the reconciled balance).

**Reconciliation** (phase 3). Each statement line has a tick for "agrees with the account's own statement" (bank, wallet, cash count), stored in `cash_reconciliations` with the line's account and amount at that moment. `cash_entries.reconciled_at` is only set while both still match, so moving a record to another account or correcting its amount un-ticks it rather than leaving a tick that no longer agrees with the bank. The statement shows the reconciled balance as of the period end (opening balance plus ticked lines) and the difference from a balance typed in from the bank's statement; "Not reconciled only" narrows the list to what's left. `POST /api/cashbook/reconcile` takes `{ items: [{ source, id }], reconciled }`; deleting a manual entry removes its tick.

## Notes for whoever (or whatever) works on this next

`AGENTS.md` is not boilerplate — Next.js 16 has real breaking changes from older training data (`proxy.ts` replacing `middleware.ts`, fully async `cookies()`/`params`, etc.). Read `node_modules/next/dist/docs/` before assuming an API works the way an earlier Next.js version's did.

Two Postgres pitfalls worth knowing before writing a migration that touches an existing function (see inline comments in `supabase/migrations/` for the incidents that taught these):

- `CREATE OR REPLACE FUNCTION` does not replace a function whose **argument count** changes — it creates a second overload instead, which surfaces as a `PGRST203` ambiguous-function error at the API layer. `DROP FUNCTION IF EXISTS <old signature>` first whenever a parameter is added or removed.
- A PL/pgSQL function declared `RETURNS TABLE (id uuid, ...)` puts `id` in scope as a variable for the whole function body — any bare `id` (or other shared column name) in that function's own SQL collides with it. Qualify every such reference with a table alias.
