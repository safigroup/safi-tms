-- Public route quote pages: safitms.com/q/<quote_slug> lists the routes a
-- company publishes, each with a "from" price per truck (or "on request"),
-- how long it usually takes and the usual wait at each border, worked out
-- from its own delivered trips; /q/<quote_slug>/<route slug> adds a quote
-- request form. Requests land in quote_requests for the company's team
-- (Safi TMS -> Quote requests). Everything public is read by the server
-- with the service role: none of these tables is reachable with the public
-- or a signed-in key.

-- A company has a quote page once quote_slug is set (by the platform
-- operator: Safi first, others later); its owners, admins and finance
-- decide what's on it and switch it on (quote_live).
alter table public.organizations
  add column quote_slug text unique
    constraint organizations_quote_slug_format
    check (quote_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(quote_slug) between 2 and 60),
  add column quote_live boolean not null default false;

comment on column public.organizations.quote_slug is
  'Address of the public quote page, safitms.com/q/<quote_slug>; null = no quote page.';
comment on column public.organizations.quote_live is
  'Whether the public quote page is switched on.';

-- What each route shows on the quote page. No row, or shown = false: not
-- on the page. price_from_usd null: "price on request"; a price past
-- valid_until shows as "on request" too.
create table public.published_routes (
  route_id        uuid primary key references public.routes(id) on delete cascade,
  org_id          uuid not null references public.organizations(id) on delete cascade,
  slug            text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 120),
  shown           boolean not null default false,
  price_from_usd  numeric(12,2) check (price_from_usd is null or price_from_usd > 0),
  valid_until     date,
  updated_by      uuid references auth.users(id) on delete set null,
  updated_at      timestamptz not null default now(),
  unique (org_id, slug)
);

alter table public.published_routes enable row level security;
revoke all on table public.published_routes from anon, authenticated;

-- A shipper's request from a quote page. route_label and price_shown_usd
-- keep what the page said when it was sent, whatever changes later.
create table public.quote_requests (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.organizations(id) on delete cascade,
  ref_no             integer not null,
  route_id           uuid references public.routes(id) on delete set null,
  route_label        text not null,
  price_shown_usd    numeric(12,2),
  cargo              text not null,
  packing            text not null check (packing in ('container_40', 'container_20', 'loose')),
  weight_t           numeric(8,2) check (weight_t is null or (weight_t > 0 and weight_t <= 100)),
  ready_on           date,
  name               text not null,
  company            text,
  phone              text not null,
  email              text,
  message            text,
  lang               text not null default 'en' check (lang in ('en', 'fr')),
  -- Where the visitor came from (the referring site), when the browser said.
  source             text,
  status             text not null default 'new' check (status in ('new', 'quoted', 'won', 'lost')),
  status_changed_at  timestamptz,
  status_changed_by  uuid references auth.users(id) on delete set null,
  ip_hash            text not null,
  created_at         timestamptz not null default now(),
  unique (org_id, ref_no)
);

create index quote_requests_org_id_created_at_idx on public.quote_requests (org_id, created_at desc);
create index quote_requests_ip_hash_created_at_idx on public.quote_requests (ip_hash, created_at);

alter table public.quote_requests enable row level security;
revoke all on table public.quote_requests from anon, authenticated;

-- QR-1, QR-2, ... per company, numbered as they arrive.
create or replace function public.quote_request_ref() returns trigger
  language plpgsql
  set search_path to ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('quote_requests:' || new.org_id::text));
  select coalesce(max(q.ref_no), 0) + 1 into new.ref_no
    from public.quote_requests q
   where q.org_id = new.org_id;
  return new;
end;
$$;

revoke execute on function public.quote_request_ref() from public, anon, authenticated;

create trigger quote_requests_ref before insert on public.quote_requests
  for each row execute function public.quote_request_ref();

-- Safi is the first company with a quote page (off until it's switched on).
update public.organizations
   set quote_slug = 'safi-transport'
 where trip_prefix = 'SAFI'
   and name ilike 'safi transport%'
   and quote_slug is null;
