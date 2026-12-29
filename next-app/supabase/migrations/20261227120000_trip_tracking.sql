-- Customer tracking links (safitms.com/t/<token>, app/t): a page a company
-- shares with its customer for one trip, showing where it is, when it's
-- expected, the notes the company chose to share and, once delivered, the
-- signed POD. Never a price, a cost or another trip.
--
--   - trip_links: one live link per trip (a stopped one can be replaced by
--     a new token). What it shows besides the status and route: the driver's
--     name, the truck and trailer plates with the container and seal, and
--     the signed POD -- each on unless switched off when sharing. It works
--     until 30 days after delivery (worked out by the page), or until it's
--     stopped. views / last_viewed_at: visits from outside the company.
--   - trip_notes.shared: a note the company chose to show on the link.
--   - count_trip_link_view: one visit, counted atomically.
--
-- Read and written through the app only: RLS on, nothing granted to anon
-- or authenticated; the function is service_role only.

create table public.trip_links (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations(id) on delete cascade,
  trip_id        uuid not null references public.trips(id) on delete cascade,
  token          text not null unique check (token ~ '^[A-Za-z0-9_-]{16,64}$'),
  show_driver    boolean not null default true,
  show_plates    boolean not null default true,
  show_pod       boolean not null default true,
  created_by     uuid,
  created_at     timestamptz not null default now(),
  stopped_at     timestamptz,
  views          integer not null default 0,
  last_viewed_at timestamptz
);

create unique index trip_links_live on public.trip_links (trip_id) where stopped_at is null;
create index trip_links_org on public.trip_links (org_id);

alter table public.trip_links enable row level security;
revoke all on table public.trip_links from anon, authenticated;

alter table public.trip_notes add column shared boolean not null default false;

create or replace function public.count_trip_link_view(p_link uuid)
returns void
language sql
security definer
set search_path to 'public'
as $function$
  update trip_links
     set views = views + 1, last_viewed_at = now()
   where id = p_link and stopped_at is null;
$function$;

revoke execute on function public.count_trip_link_view(uuid) from public, anon, authenticated;
grant execute on function public.count_trip_link_view(uuid) to service_role;
