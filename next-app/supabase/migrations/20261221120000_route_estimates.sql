-- Route estimates worked out from what trips actually cost, kept current.
--
-- The Estimator used to multiply hand-typed lines per route (route_cost_
-- templates), so most routes had no estimate at all. It now runs a model
-- over each company's completed trips (lib/estimates/model.ts): fuel as
-- litres needed x today's diesel price where it's bought, border paperwork
-- per crossing pooled across every route that uses it, and the rest from
-- the route's own trips blended with the company's average while a route
-- has few. Costs paid in TZS or ZMW are valued at today's exchange rate.
-- Hand-typed template lines stay, as overrides of one line.
--
--   fuel_prices        diesel prices a company enters (official caps, from
--                      EWURA in Tanzania or ERB in Zambia, or a figure of
--                      its own). org_id null is reserved for official
--                      prices fetched automatically, shared by everyone.
--   estimate_settings  a company's own figures for the model: for now the
--                      fleet's km per litre, until enough trips with every
--                      fill's litres logged measure it.
--   route_estimates    one estimate per route per day, written by the daily
--                      job (/api/cron/route-estimates) and on demand, kept
--                      as history so a change can be seen and explained.
--
-- All three are read and written only through the app's server.

create table public.fuel_prices (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid references public.organizations(id) on delete cascade,
  country      text not null check (country ~ '^[A-Z]{2}$'),
  place        text check (place is null or length(place) <= 80),
  price        numeric(12, 4) not null check (price > 0),
  currency     text not null check (currency ~ '^[A-Z]{3}$'),
  effective_on date not null,
  source       text not null default 'manual' check (source in ('manual', 'ewura', 'erb')),
  note         text check (note is null or length(note) <= 200),
  created_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now()
);

create index fuel_prices_org_country_idx on public.fuel_prices (org_id, country, effective_on desc);

comment on table public.fuel_prices is
  'Diesel prices per country (and town) behind the route estimates; org_id null = official, shared.';

create table public.estimate_settings (
  org_id       uuid primary key references public.organizations(id) on delete cascade,
  km_per_litre numeric(5, 2) check (km_per_litre is null or km_per_litre between 0.5 and 10),
  updated_by   uuid references auth.users(id) on delete set null,
  updated_at   timestamptz not null default now()
);

comment on column public.estimate_settings.km_per_litre is
  'The fleet''s km per litre, used until trips with every fill''s litres logged measure it.';

create table public.route_estimates (
  org_id       uuid not null references public.organizations(id) on delete cascade,
  route_id     uuid not null references public.routes(id) on delete cascade,
  computed_on  date not null,
  computed_at  timestamptz not null default now(),
  total_usd    numeric(12, 2),
  low_usd      numeric(12, 2),
  high_usd     numeric(12, 2),
  confidence   text not null check (confidence in ('good', 'fair', 'low', 'none')),
  route_trips  integer not null default 0,
  detail       jsonb not null,
  primary key (org_id, route_id, computed_on)
);

create index route_estimates_route_idx on public.route_estimates (route_id, computed_on desc);

comment on table public.route_estimates is
  'One estimated trip cost per route per day (lib/estimates/model.ts); detail holds the lines and the assumptions behind them.';

alter table public.fuel_prices enable row level security;
alter table public.estimate_settings enable row level security;
alter table public.route_estimates enable row level security;

create policy "org_isolation" on public.fuel_prices
  for all to public
  using ((org_id in (select public.current_org_ids() as current_org_ids)))
  with check ((org_id in (select public.current_org_ids() as current_org_ids)));

create policy "org_isolation" on public.estimate_settings
  for all to public
  using ((org_id in (select public.current_org_ids() as current_org_ids)))
  with check ((org_id in (select public.current_org_ids() as current_org_ids)));

create policy "org_isolation" on public.route_estimates
  for all to public
  using ((org_id in (select public.current_org_ids() as current_org_ids)))
  with check ((org_id in (select public.current_org_ids() as current_org_ids)));

revoke all on table public.fuel_prices from public, anon, authenticated;
revoke all on table public.estimate_settings from public, anon, authenticated;
revoke all on table public.route_estimates from public, anon, authenticated;
grant select, insert, update, delete on table public.fuel_prices to service_role;
grant select, insert, update, delete on table public.estimate_settings to service_role;
grant select, insert, update, delete on table public.route_estimates to service_role;
