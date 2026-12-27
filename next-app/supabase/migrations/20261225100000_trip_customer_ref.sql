-- The New trip pop-up (Board):
--   - trips.customer_ref: the customer's own reference for the job (their
--     PO, booking or BL number), which prints on the invoice. trip_board
--     gains it as its last column (CREATE OR REPLACE VIEW can only add at
--     the end); trip_board otherwise as in 20261220100000_extras_earned.sql.
--   - create_trip takes it (p_customer_ref, last). Its arg count changes,
--     so the old 16-arg signature is dropped first rather than left as a
--     second overload. The trip number's year is now the company's
--     (org_today), not the UTC date's, so a trip keyed in just after
--     midnight on 1 January is numbered in the new year.
--   - create_trips: the same job on several trucks, one trip each, in one
--     transaction -- one bad truck stops them all.
--
-- New functions are locked down like the rest (service_role only).

alter table public.trips add column customer_ref text;
alter table public.trips add constraint trips_customer_ref_len check (customer_ref is null or char_length(customer_ref) <= 80);

-- security_invoker restated (CREATE OR REPLACE VIEW replaces the options);
-- its grants carry over.
create or replace view "public"."trip_board" with (security_invoker=on) AS  SELECT t.id AS trip_id,
    t.org_id,
    t.trip_no,
    t.status,
    c.name AS customer,
    r.name AS route,
    COALESCE(t.borders, r.borders) AS borders,
    r.target_days,
    tk.fleet_no,
    tk.horse_reg,
    d.full_name AS driver,
    t.commodity,
    t.tonnage,
    t.container_no,
    t.actual_load_date,
    t.planned_eta,
    t.actual_delivery_at,
    t.pod_received_at,
    span.days AS days_running,
    (span.days > r.target_days) AS over_target,
    t.revenue_amount AS revenue_usd,
    COALESCE(cost.total, (0)::numeric) AS cost_usd,
    ((t.revenue_amount + COALESCE(extra.total, (0)::numeric)) - COALESCE(cost.total, (0)::numeric)) AS margin_usd,
        CASE
            WHEN ((t.revenue_amount + COALESCE(extra.total, (0)::numeric)) > (0)::numeric) THEN round(((((t.revenue_amount + COALESCE(extra.total, (0)::numeric)) - COALESCE(cost.total, (0)::numeric)) / (t.revenue_amount + COALESCE(extra.total, (0)::numeric))) * (100)::numeric), 1)
            ELSE NULL::numeric
        END AS margin_pct,
    COALESCE(cost.entries, (0)::bigint) AS cost_entries,
    COALESCE(doc.pending, (0)::bigint) AS docs_pending,
    COALESCE(doc.pod_in, false) AS pod_in_hand,
    ( SELECT te.location
           FROM public.trip_events te
          WHERE ((te.trip_id = t.id) AND (te.event_type ~~ 'border%'::text))
          ORDER BY te.occurred_at DESC
         LIMIT 1) AS last_border,
    ( SELECT te.occurred_at
           FROM public.trip_events te
          WHERE ((te.trip_id = t.id) AND (te.event_type ~~ 'border%'::text))
          ORDER BY te.occurred_at DESC
         LIMIT 1) AS last_border_at,
    tk.id AS truck_id,
    t.customer_id,
    t.route_id,
    t.driver_id,
    t.seal_no,
    t.agent_name,
    t.volume_cbm,
    t.planned_load_date,
    t.trailer_reg,
    r.origin,
    r.destination,
    COALESCE(extra.total, (0)::numeric) AS extras_usd,
    t.customer_ref
   FROM (((((((((public.trips t
     JOIN public.customers c ON ((c.id = t.customer_id)))
     JOIN public.routes r ON ((r.id = t.route_id)))
     LEFT JOIN public.organizations o ON ((o.id = t.org_id)))
     LEFT JOIN public.trucks tk ON ((tk.id = t.truck_id)))
     LEFT JOIN public.drivers d ON ((d.id = t.driver_id)))
     -- NULL until the trip starts loading; NULL > target_days is NULL too.
     LEFT JOIN LATERAL ( SELECT (((COALESCE(t.actual_delivery_at, now()) AT TIME ZONE COALESCE(o.time_zone, 'UTC'::text)))::date - t.actual_load_date) AS days) span ON (true))
     LEFT JOIN LATERAL ( SELECT sum(tc.amount_usd) AS total,
            count(*) AS entries
           FROM public.trip_costs tc
          WHERE (tc.trip_id = t.id)) cost ON (true))
     -- Extra charges the customer agreed to, in USD: each at the rate on
     -- file on its day (the day it was incurred, else the day it was
     -- agreed), or the oldest rate when that day predates them all.
     LEFT JOIN LATERAL ( SELECT round(sum((ec.amount *
                CASE
                    WHEN (ec.currency = 'USD'::bpchar) THEN (1)::numeric
                    ELSE COALESCE(( SELECT fx.rate_to_usd
                       FROM public.fx_rates fx
                      WHERE ((fx.org_id = ec.org_id) AND (fx.currency = ec.currency) AND (fx.effective_on <= COALESCE(ec.incurred_on, ((ec.agreed_at AT TIME ZONE COALESCE(o.time_zone, 'UTC'::text)))::date)))
                      ORDER BY fx.effective_on DESC
                     LIMIT 1), ( SELECT fx.rate_to_usd
                       FROM public.fx_rates fx
                      WHERE ((fx.org_id = ec.org_id) AND (fx.currency = ec.currency))
                      ORDER BY fx.effective_on
                     LIMIT 1))
                END)), 2) AS total
           FROM public.trip_charges ec
          WHERE ((ec.trip_id = t.id) AND (ec.agreed_at IS NOT NULL))) extra ON (true))
     LEFT JOIN LATERAL ( SELECT count(*) FILTER (WHERE (td.status = 'pending'::public.doc_status)) AS pending,
            bool_or(((td.doc_type = 'pod'::public.doc_type) AND (td.status = 'received'::public.doc_status))) AS pod_in
           FROM public.trip_documents td
          WHERE (td.trip_id = t.id)) doc ON (true))
  WHERE (t.status <> 'cancelled'::public.trip_status);

drop function if exists public.create_trip(
  uuid, uuid, uuid, numeric, uuid, uuid, text, numeric, text, text, date, date, uuid, text[], text, numeric
);

create or replace function public.create_trip(
  p_org uuid,
  p_customer uuid,
  p_route uuid,
  p_revenue numeric,
  p_truck uuid default null,
  p_driver uuid default null,
  p_commodity text default null,
  p_tonnage numeric default null,
  p_container_no text default null,
  p_seal_no text default null,
  p_load_date date default null,
  p_eta date default null,
  p_user uuid default null,
  p_borders text[] default null,
  p_agent_name text default null,
  p_volume_cbm numeric default null,
  p_customer_ref text default null
)
returns table (id uuid, trip_no text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_trip_no text;
  v_status trip_status;
  v_id uuid;
  y int := extract(year from public.org_today(p_org));
  n int;
  prefix text;
begin
  if not exists (select 1 from organizations o where o.id = p_org) then
    raise exception 'organisation not found';
  end if;

  if not exists (select 1 from customers c where c.id = p_customer and c.org_id = p_org) then
    raise exception 'customer does not belong to this organisation';
  end if;

  if not exists (select 1 from routes r where r.id = p_route and r.org_id = p_org) then
    raise exception 'route does not belong to this organisation';
  end if;

  if p_truck is not null and not exists (select 1 from trucks tk where tk.id = p_truck and tk.org_id = p_org) then
    raise exception 'truck does not belong to this organisation';
  end if;

  if p_driver is not null and not exists (select 1 from drivers d where d.id = p_driver and d.org_id = p_org) then
    raise exception 'driver does not belong to this organisation';
  end if;

  if p_revenue is null or p_revenue <= 0 then
    raise exception 'revenue must be a positive amount';
  end if;

  select o.trip_prefix into prefix from organizations o where o.id = p_org;
  insert into trip_counters (org_id, year, last_no)
  values (p_org, y, 1)
  on conflict (org_id, year) do update set last_no = trip_counters.last_no + 1
  returning last_no into n;
  v_trip_no := format('%s-%s-%s', prefix, y, lpad(n::text, 4, '0'));

  v_status := case when p_truck is not null and p_driver is not null then 'allocated' else 'draft' end;

  insert into trips (
    org_id, trip_no, status, customer_id, route_id, truck_id, driver_id,
    commodity, tonnage, container_no, seal_no,
    revenue_amount, revenue_currency,
    planned_load_date, planned_eta, created_by, borders, agent_name, volume_cbm, customer_ref
  ) values (
    p_org, v_trip_no, v_status, p_customer, p_route, p_truck, p_driver,
    p_commodity, p_tonnage, p_container_no, p_seal_no,
    p_revenue, 'USD',
    p_load_date, p_eta, p_user, p_borders, p_agent_name, p_volume_cbm, nullif(btrim(p_customer_ref), '')
  ) returning trips.id into v_id;

  insert into trip_documents (org_id, trip_id, doc_type, status)
  select p_org, v_id, d, 'pending'
  from unnest(array['consignment_note','packing_list','t1_transit','pod']::doc_type[]) as d;

  return query select v_id, v_trip_no;
end;
$function$;

revoke execute on function public.create_trip(uuid, uuid, uuid, numeric, uuid, uuid, text, numeric, text, text, date, date, uuid, text[], text, numeric, text) from public, anon, authenticated;
grant execute on function public.create_trip(uuid, uuid, uuid, numeric, uuid, uuid, text, numeric, text, text, date, date, uuid, text[], text, numeric, text) to service_role;

-- One job on several trucks: a trip for each entry of p_rigs, in order --
-- [{ "truck": uuid|null, "driver": uuid|null, "container": text|null,
-- "seal": text|null }, ...] (1 to 20) -- everything else the same.
-- The same truck or driver can't be on two of them.
create or replace function public.create_trips(
  p_org uuid,
  p_customer uuid,
  p_route uuid,
  p_revenue numeric,
  p_rigs jsonb,
  p_commodity text default null,
  p_tonnage numeric default null,
  p_load_date date default null,
  p_eta date default null,
  p_user uuid default null,
  p_borders text[] default null,
  p_agent_name text default null,
  p_volume_cbm numeric default null,
  p_customer_ref text default null
)
returns table (id uuid, trip_no text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rig jsonb;
  v_truck uuid;
  v_driver uuid;
  v_n int;
begin
  if jsonb_typeof(p_rigs) is distinct from 'array' then
    raise exception 'say which trucks go';
  end if;
  v_n := jsonb_array_length(p_rigs);
  if v_n < 1 or v_n > 20 then
    raise exception 'a job can have 1 to 20 trucks';
  end if;
  if (select count(distinct r->>'truck') from jsonb_array_elements(p_rigs) r where nullif(r->>'truck', '') is not null)
     <> (select count(*) from jsonb_array_elements(p_rigs) r where nullif(r->>'truck', '') is not null) then
    raise exception 'the same truck is on the job twice';
  end if;
  if (select count(distinct r->>'driver') from jsonb_array_elements(p_rigs) r where nullif(r->>'driver', '') is not null)
     <> (select count(*) from jsonb_array_elements(p_rigs) r where nullif(r->>'driver', '') is not null) then
    raise exception 'the same driver is on the job twice';
  end if;

  for v_rig in select value from jsonb_array_elements(p_rigs) loop
    v_truck := nullif(v_rig->>'truck', '')::uuid;
    v_driver := nullif(v_rig->>'driver', '')::uuid;
    return query
      select ct.id, ct.trip_no
        from public.create_trip(
          p_org, p_customer, p_route, p_revenue, v_truck, v_driver,
          p_commodity, p_tonnage,
          nullif(btrim(v_rig->>'container'), ''), nullif(btrim(v_rig->>'seal'), ''),
          p_load_date, p_eta, p_user, p_borders, p_agent_name, p_volume_cbm, p_customer_ref
        ) ct;
  end loop;
end;
$function$;

revoke execute on function public.create_trips(uuid, uuid, uuid, numeric, jsonb, text, numeric, date, date, uuid, text[], text, numeric, text) from public, anon, authenticated;
grant execute on function public.create_trips(uuid, uuid, uuid, numeric, jsonb, text, numeric, date, date, uuid, text[], text, numeric, text) to service_role;
