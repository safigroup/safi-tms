-- Visits to the public quote pages (app/q), counted per company, page and
-- day on the company's calendar: route_id null is the company's own page.
-- Only counts -- nothing about who visited. A browser counts once a page a
-- day, and signed-in people (the company's own team) don't count at all
-- (POST /api/quote-views). Shown in Safi TMS -> Quote requests.
create table public.quote_page_views (
  org_id     uuid not null references public.organizations(id) on delete cascade,
  route_id   uuid references public.routes(id) on delete cascade,
  route_key  uuid generated always as (coalesce(route_id, '00000000-0000-0000-0000-000000000000'::uuid)) stored,
  day        date not null,
  views      integer not null default 0 check (views >= 0),
  primary key (org_id, route_key, day)
);

alter table public.quote_page_views enable row level security;
revoke all on table public.quote_page_views from anon, authenticated;

-- One more visit: the server calls it with the service role.
create or replace function public.count_quote_view(p_org uuid, p_route uuid, p_day date) returns void
  language sql
  set search_path to ''
as $$
  insert into public.quote_page_views (org_id, route_id, day, views)
  values (p_org, p_route, p_day, 1)
  on conflict (org_id, route_key, day) do update set views = public.quote_page_views.views + 1;
$$;

revoke execute on function public.count_quote_view(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.count_quote_view(uuid, uuid, date) to service_role;
