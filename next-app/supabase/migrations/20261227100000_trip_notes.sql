-- Trip notes and closing several trips at once (the Board):
--   - trip_notes: short updates on a trip ("Queue at Kasumbalesa, papers
--     with the agent"), with who wrote them and when. Read and written
--     through the app only (RLS on, nothing granted to anon/authenticated).
--   - trip_board gains the latest note and when, as its last columns
--     (CREATE OR REPLACE VIEW can only add at the end); otherwise as in
--     20261225100000_trip_customer_ref.sql.
--   - close_trips: closes invoiced trips together, in one transaction --
--     any that isn't invoiced stops them all -- through advance_trip_status,
--     so each is logged as closing one by one would be.

create table public.trip_notes (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations(id) on delete cascade,
  trip_id    uuid not null references public.trips(id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 1000),
  created_by uuid,
  created_at timestamptz not null default now()
);

create index trip_notes_trip on public.trip_notes (trip_id, created_at desc);
create index trip_notes_org on public.trip_notes (org_id);

alter table public.trip_notes enable row level security;
revoke all on table public.trip_notes from anon, authenticated;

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
    t.customer_ref,
    note.body AS latest_note,
    note.created_at AS latest_note_at
   FROM ((((((((((public.trips t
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
     -- The trip's latest note, for the Board's list.
     LEFT JOIN LATERAL ( SELECT n.body,
            n.created_at
           FROM public.trip_notes n
          WHERE (n.trip_id = t.id)
          ORDER BY n.created_at DESC
         LIMIT 1) note ON (true))
  WHERE (t.status <> 'cancelled'::public.trip_status);

create or replace function public.close_trips(p_org uuid, p_trips uuid[], p_user uuid default null)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_bad text;
begin
  if p_trips is null or cardinality(p_trips) = 0 then
    raise exception 'choose the trips to close';
  end if;
  if cardinality(p_trips) > 200 then
    raise exception 'close at most 200 trips at a time';
  end if;

  select string_agg(coalesce(t.trip_no, x::text), ', ') into v_bad
    from unnest(p_trips) x
    left join trips t on t.id = x and t.org_id = p_org
   where t.id is null or t.status <> 'invoiced';
  if v_bad is not null then
    raise exception 'only invoiced trips can be closed: %', v_bad;
  end if;

  foreach v_id in array (select array_agg(distinct x) from unnest(p_trips) x) loop
    perform public.advance_trip_status(v_id, p_org, 'closed', p_user);
  end loop;
  return (select count(distinct x) from unnest(p_trips) x);
end;
$function$;

revoke execute on function public.close_trips(uuid, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.close_trips(uuid, uuid[], uuid) to service_role;
