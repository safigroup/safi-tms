-- Each truck's fuel use, worked out with the route estimates.
--
-- The daily estimates job (/api/cron/route-estimates, and "work it out
-- again") now also measures every truck from its completed trips whose
-- every fill has its litres logged: the litres it burned per 100 km of
-- route, and how that compares with other trucks on the same routes
-- (lib/estimates/model.ts, truckFuelUse). The Estimator lists them, flags
-- a truck burning well above the rest, and can price a route's fuel at a
-- chosen truck's rate. One row per truck, replaced each time with the
-- day's figures.
--
-- Read and written only through the app's server.

create table public.truck_fuel_use (
  org_id                   uuid not null references public.organizations(id) on delete cascade,
  truck_id                 uuid not null references public.trucks(id) on delete cascade,
  computed_on              date not null,
  trips                    integer not null default 0 check (trips >= 0),
  measured_trips           integer not null default 0 check (measured_trips >= 0),
  litres_per_100km         numeric(6, 1) check (litres_per_100km is null or litres_per_100km > 0),
  fleet_litres_per_100km   numeric(6, 1) check (fleet_litres_per_100km is null or fleet_litres_per_100km > 0),
  -- +0.120 = 12% more than other trucks on the same routes
  vs_fleet                 numeric(6, 3) check (vs_fleet is null or vs_fleet > -1),
  last_trip_on             date,
  primary key (org_id, truck_id)
);

comment on table public.truck_fuel_use is
  'Each truck''s litres per 100 km of route from trips with every fill''s litres logged, and the fleet''s; replaced daily.';

alter table public.truck_fuel_use enable row level security;

create policy "org_isolation" on public.truck_fuel_use
  for all to public
  using ((org_id in (select public.current_org_ids() as current_org_ids)))
  with check ((org_id in (select public.current_org_ids() as current_org_ids)));

revoke all on table public.truck_fuel_use from public, anon, authenticated;
grant select, insert, update, delete on table public.truck_fuel_use to service_role;
