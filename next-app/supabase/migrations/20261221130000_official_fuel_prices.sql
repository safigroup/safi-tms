-- Official diesel prices fetched automatically for the route estimates.
--
-- Every morning /api/cron/fuel-prices looks for the newest notice from each
-- regulator -- EWURA's monthly cap prices for Tanzania (a price per town)
-- and ERB's pump price statement for Zambia (one national price) -- reads
-- the diesel price out of it, checks it, and saves it in fuel_prices with
-- org_id null: official, shared by every company. A notice the app's own
-- reader can't read (a scan, a new layout) is read by Claude instead, and
-- checked the same way. A price that fails the checks isn't saved.
--
--   fuel_price_checks  one row per look at a regulator's site: what was
--                      found and what came of it, shown in the Estimator so
--                      a late or unreadable notice is noticed. Pruned after
--                      180 days by the job itself.
--
-- Written and read only through the app's server.

create table public.fuel_price_checks (
  id            uuid primary key default gen_random_uuid(),
  source        text not null check (source in ('ewura', 'erb')),
  checked_at    timestamptz not null default now(),
  -- new: prices saved; unchanged: the newest notice is already in;
  -- failed: no notice found, or it couldn't be read;
  -- refused: read, but the prices failed the checks
  outcome       text not null check (outcome in ('new', 'unchanged', 'failed', 'refused')),
  notice_url    text check (notice_url is null or length(notice_url) <= 500),
  notice_title  text check (notice_title is null or length(notice_title) <= 200),
  effective_on  date,
  places        integer check (places is null or places >= 0),
  read_by       text check (read_by is null or read_by in ('parser', 'claude')),
  detail        text check (detail is null or length(detail) <= 500)
);

create index fuel_price_checks_source_idx on public.fuel_price_checks (source, checked_at desc);

comment on table public.fuel_price_checks is
  'Each automatic look for a new EWURA or ERB notice, and its outcome (lib/fuel/official.ts).';

-- One official price per town per notice: a check run twice can't save it twice.
create unique index fuel_prices_official_key
  on public.fuel_prices (source, country, coalesce(place, ''), effective_on)
  where org_id is null;

-- Official prices are looked up by source and date.
create index fuel_prices_official_idx
  on public.fuel_prices (source, effective_on desc)
  where org_id is null;

alter table public.fuel_price_checks enable row level security;
-- no policies: only the server (service role) reads or writes it

revoke all on public.fuel_price_checks from public, anon, authenticated;
grant select, insert, update, delete on public.fuel_price_checks to service_role;
