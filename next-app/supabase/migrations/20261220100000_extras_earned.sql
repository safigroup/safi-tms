-- What a trip earns counts the extra charges its customer agreed to
-- (trip_charges, 20261218100000_extra_charges.sql): trip_board gains
-- extras_usd -- agreed charges in USD, each at the rate on file on its day
-- -- added as the last column (CREATE OR REPLACE VIEW can only add at the
-- end), and its margin (margin_usd, margin_pct) is freight plus extras less
-- costs. revenue_usd stays the agreed freight alone: billing, payment
-- schedules and the freight figures go on reading it as before.
--
-- trip_board as in 20261126100000_trip_trailer.sql otherwise.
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
    COALESCE(extra.total, (0)::numeric) AS extras_usd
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
