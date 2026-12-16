-- Monthly billing. Some customers run several trips a month and want one
-- bill: their trips go on a single invoice per month, a line per trip,
-- instead of an invoice per trip per payment milestone.
--
--   customers.billing   per_trip         -- as before: an invoice per milestone per trip
--                       monthly          -- everything on the monthly invoice
--                       monthly_advance  -- advances (milestones that don't need
--                                           the POD) still raised trip by trip;
--                                           the balance on the monthly invoice
--
-- A trip belongs to the month it was delivered (the company's calendar)
-- and needs its POD in hand to be billed; one delivered in October whose
-- POD only came in November goes on November's invoice or a later one.
-- Monthly invoices take the next number in the usual sequence,
-- invoice_type 'monthly', and the month they cover in period_start /
-- period_end. Payments are recorded against the whole invoice as before;
-- reports already spread them across its trips in proportion.

alter table public.customers
  add column billing text not null default 'per_trip'
  constraint customers_billing_check check (billing in ('per_trip', 'monthly', 'monthly_advance'));

alter table public.invoices
  add column period_start date,
  add column period_end date;

alter table public.invoices
  add constraint invoices_period_check check (
    (period_start is null) = (period_end is null)
    and (period_start is null or period_end >= period_start)
  );

-- raise_invoice: unchanged except that it locks the trip and refuses what a
-- monthly-billed customer has moved to the monthly invoice.
create or replace function public.raise_invoice (
  p_trip      uuid,
  p_seq       int,
  p_org       uuid default null,
  p_user      uuid default null,
  p_issued_on date default null
)
  returns uuid
  language plpgsql
  security definer
  set search_path to 'public'
  AS $function$
declare
  t              trips%rowtype;
  v_no           text;
  v_id           uuid;
  v_desc         text;
  v_schedule_cid uuid;
  v_label        text;
  v_pct          numeric;
  v_requires_pod boolean;
  v_cum_pct      numeric;
  v_already      numeric;
  v_amount       numeric(14,2);
  v_max_seq      int;
  v_days         int;
  v_today        date;
  v_issued       date;
  v_pod_day      date;
  v_billing      text;
begin
  -- Locked, so a monthly invoice raised at the same moment can't bill the
  -- same money again.
  select * into t from trips where id = p_trip for update;
  if not found then raise exception 'trip not found'; end if;

  if p_org is not null then
    if t.org_id <> p_org then
      raise exception 'not authorized for this organisation';
    end if;
  else
    if not exists (select 1 from memberships where org_id = t.org_id and user_id = auth.uid()) then
      raise exception 'not a member of this organisation';
    end if;
  end if;

  if t.revenue_amount is null or t.revenue_amount <= 0 then
    raise exception 'trip has no revenue figure to invoice';
  end if;

  -- Resolve once whether this customer has their own schedule (fully
  -- overrides the default) or falls back to it, and use this same resolved
  -- owner for every query below -- never per-row -- so a customer can't
  -- end up with fields mixed from both schedules.
  if exists (select 1 from payment_milestones where org_id = t.org_id and customer_id = t.customer_id) then
    v_schedule_cid := t.customer_id;
  else
    v_schedule_cid := null;
  end if;

  select label, pct, requires_pod
    into v_label, v_pct, v_requires_pod
    from payment_milestones
   where org_id = t.org_id
     and customer_id is not distinct from v_schedule_cid
     and seq = p_seq;

  if not found then
    raise exception 'no such payment milestone';
  end if;

  -- Customers billed monthly have their trips put on one invoice a month
  -- (raise_monthly_invoice). 'monthly' bills everything there;
  -- 'monthly_advance' still takes advances -- milestones that don't need
  -- the POD -- trip by trip, and leaves the rest to the monthly invoice.
  select billing into v_billing from customers where id = t.customer_id;
  if v_billing = 'monthly' then
    raise exception 'this customer is billed monthly — invoice the trip from Billing → Monthly';
  elsif v_billing = 'monthly_advance' and v_requires_pod then
    raise exception 'this customer''s balance is billed monthly — invoice it from Billing → Monthly';
  end if;

  -- The only two gates that exist today, now applied per-milestone instead
  -- of hardcoded to the specific names "delivery"/"loading": a milestone
  -- flagged requires_pod stays locked until POD is in hand; every other
  -- milestone just needs the trip to have started.
  if v_requires_pod then
    if t.pod_received_at is null then
      raise exception 'POD not received — this milestone cannot be invoiced yet';
    end if;
  else
    if t.status in ('draft','allocated') then
      raise exception 'trip has not started loading yet';
    end if;
  end if;

  -- The issue date: today unless one was given, never in the future, and
  -- never before the stage this milestone bills (the gates just above,
  -- applied to the date instead of to today).
  v_today := org_today(t.org_id);
  v_issued := coalesce(p_issued_on, v_today);

  if v_issued > v_today then
    raise exception 'the issue date can''t be later than today (%)', v_today;
  end if;

  if v_requires_pod then
    select (t.pod_received_at at time zone o.time_zone)::date into v_pod_day
      from organizations o where o.id = t.org_id;
    if v_pod_day is not null and v_issued < v_pod_day then
      raise exception 'the POD was received on % — this invoice can''t be dated before that', v_pod_day;
    end if;
  elsif t.actual_load_date is not null and v_issued < t.actual_load_date then
    raise exception 'loading started on % — this invoice can''t be dated before that', t.actual_load_date;
  end if;

  -- Amount is the cumulative percent through this milestone minus whatever
  -- has already been invoiced for the trip -- the same rounding-drift-guard
  -- trick the old "delivery = whatever's left" logic used, generalized so
  -- the schedule's last milestone always absorbs any remainder. This is
  -- also what catches a duplicate/already-invoiced milestone (v_amount
  -- comes out <= 0), correctly, even across a schedule that was edited
  -- after some of the trip's milestones were already invoiced.
  select coalesce(sum(pct), 0) into v_cum_pct
    from payment_milestones
   where org_id = t.org_id
     and customer_id is not distinct from v_schedule_cid
     and seq <= p_seq;

  select coalesce(sum(il.line_total), 0) into v_already
    from invoices i
    join invoice_lines il on il.invoice_id = i.id
   where il.trip_id = p_trip
     and i.status <> 'cancelled';

  v_amount := round(t.revenue_amount * v_cum_pct / 100, 2) - v_already;
  if v_amount <= 0 then
    raise exception 'nothing left to invoice for this milestone';
  end if;

  select coalesce(payment_days, 0) into v_days from customers where id = t.customer_id;
  v_no := next_invoice_no(t.org_id);

  insert into invoices (org_id, invoice_no, customer_id, status, invoice_type,
                        currency, subtotal, downpayment, total_due, issued_on, due_on,
                        milestone_seq)
  values (t.org_id, v_no, t.customer_id, 'issued', v_label,
          t.revenue_currency, v_amount, 0, v_amount,
          v_issued, v_issued + v_days, p_seq)
  returning id into v_id;

  v_desc := format('%s — %s (%s)',
    t.trip_no,
    (select name from routes where id = t.route_id),
    v_label);

  insert into invoice_lines (org_id, invoice_id, trip_id, description, quantity, unit_price)
  values (t.org_id, v_id, p_trip, v_desc, 1, v_amount);

  -- Flips to invoiced once the milestone just raised is the schedule's
  -- last (highest seq) -- generalizes the old p_type in ('delivery','full')
  -- check, which was really just "this was the final invoice for the trip".
  select max(seq) into v_max_seq
    from payment_milestones
   where org_id = t.org_id
     and customer_id is not distinct from v_schedule_cid;

  if p_seq = v_max_seq then
    perform set_config('app.acting_user_id', coalesce(p_user::text, ''), true);
    update trips set status = 'invoiced' where id = p_trip and status = 'pod_received';
  end if;

  return v_id;
end $function$;

revoke execute on function public.raise_invoice(uuid, int, uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.raise_invoice(uuid, int, uuid, uuid, date) to service_role;

-- One invoice for a monthly-billed customer: the trips picked (from
-- Billing -> Monthly), each billed for whatever of its revenue isn't
-- invoiced yet (so after an advance, the balance). Every trip must be the
-- customer's, delivered on or before the month's last day, with its POD in
-- hand, and in one currency. Dated the month's last day unless another day
-- is given -- never in the future, never before a POD on it was received.
-- Trips waiting on this as their final invoice move to 'invoiced'.
create or replace function public.raise_monthly_invoice (
  p_customer  uuid,
  p_month     date,
  p_trips     uuid[],
  p_org       uuid,
  p_user      uuid default null,
  p_issued_on date default null
)
  returns uuid
  language plpgsql
  security definer
  set search_path to 'public'
  AS $function$
declare
  c            customers%rowtype;
  t            record;
  v_tz         text;
  v_today      date;
  v_end        date;
  v_issued     date;
  v_currency   text;
  v_latest_pod date;
  v_found      int;
  v_already    numeric;
  v_amount     numeric(14,2);
  v_total      numeric(14,2) := 0;
  v_no         text;
  v_id         uuid;
begin
  select * into c from customers where id = p_customer;
  if not found or c.org_id <> p_org then
    raise exception 'customer not found';
  end if;
  if c.billing not in ('monthly', 'monthly_advance') then
    raise exception 'this customer is billed per trip — switch them to monthly billing in Admin → Customers first';
  end if;

  if p_month is null or p_month <> date_trunc('month', p_month)::date then
    raise exception 'pick the month to invoice';
  end if;
  v_end := (p_month + interval '1 month - 1 day')::date;

  if p_trips is null or cardinality(p_trips) = 0 then
    raise exception 'pick at least one trip to invoice';
  end if;
  if cardinality(p_trips) <> (select count(distinct x) from unnest(p_trips) x) then
    raise exception 'a trip is listed twice';
  end if;

  select coalesce(time_zone, 'UTC') into v_tz from organizations where id = p_org;
  v_today := org_today(p_org);

  -- Locked, so two people raising at the same moment can't bill a trip twice.
  perform 1 from trips where id = any(p_trips) and org_id = p_org for update;
  select count(*) into v_found from trips where id = any(p_trips) and org_id = p_org;
  if v_found <> cardinality(p_trips) then
    raise exception 'trip not found';
  end if;

  for t in
    select tr.trip_no, tr.customer_id, tr.status, tr.actual_delivery_at, tr.pod_received_at,
           tr.revenue_amount, tr.revenue_currency,
           (tr.actual_delivery_at at time zone v_tz)::date as delivered_on,
           (tr.pod_received_at at time zone v_tz)::date as pod_on
      from trips tr
     where tr.id = any(p_trips)
  loop
    if t.customer_id <> p_customer then
      raise exception '% is another customer''s trip', t.trip_no;
    end if;
    if t.status = 'cancelled' then
      raise exception '% was cancelled', t.trip_no;
    end if;
    if t.actual_delivery_at is null then
      raise exception '% hasn''t been delivered yet', t.trip_no;
    end if;
    if t.delivered_on > v_end then
      raise exception '% was delivered on %, after this month', t.trip_no, t.delivered_on;
    end if;
    if t.pod_received_at is null then
      raise exception '% has no POD yet — it can go on a later month''s invoice once the POD is in', t.trip_no;
    end if;
    if t.revenue_amount is null or t.revenue_amount <= 0 then
      raise exception '% has no revenue figure to invoice', t.trip_no;
    end if;
    if v_currency is null then
      v_currency := t.revenue_currency;
    elsif v_currency <> t.revenue_currency then
      raise exception 'these trips are in different currencies (% and %) — invoice each currency separately', v_currency, t.revenue_currency;
    end if;
    v_latest_pod := greatest(v_latest_pod, t.pod_on);
  end loop;

  v_issued := coalesce(p_issued_on, least(v_today, greatest(v_end, v_latest_pod)));
  if v_issued > v_today then
    raise exception 'the issue date can''t be later than today (%)', v_today;
  end if;
  if v_issued < v_latest_pod then
    raise exception 'a POD on this invoice was received on % — it can''t be dated before that', v_latest_pod;
  end if;

  v_no := next_invoice_no(p_org);
  insert into invoices (org_id, invoice_no, customer_id, status, invoice_type,
                        currency, subtotal, downpayment, total_due, issued_on, due_on,
                        milestone_seq, period_start, period_end)
  values (p_org, v_no, p_customer, 'issued', 'monthly',
          v_currency, 0, 0, 0,
          v_issued, v_issued + coalesce(c.payment_days, 0),
          null, p_month, v_end)
  returning id into v_id;

  -- A line per trip, in the order they were delivered.
  for t in
    select tr.id, tr.trip_no, tr.revenue_amount, r.name as route
      from trips tr
      join routes r on r.id = tr.route_id
     where tr.id = any(p_trips)
     order by tr.actual_delivery_at, tr.trip_no
  loop
    select coalesce(sum(il.line_total), 0) into v_already
      from invoices i
      join invoice_lines il on il.invoice_id = i.id
     where il.trip_id = t.id
       and i.status <> 'cancelled'
       and i.id <> v_id;

    v_amount := round(t.revenue_amount, 2) - v_already;
    if v_amount <= 0 then
      raise exception '% is already fully invoiced', t.trip_no;
    end if;

    insert into invoice_lines (org_id, invoice_id, trip_id, description, quantity, unit_price)
    values (p_org, v_id, t.id,
            format('%s — %s%s', t.trip_no, t.route, case when v_already > 0 then ' (balance)' else '' end),
            1, v_amount);
    v_total := v_total + v_amount;
  end loop;

  update invoices set subtotal = v_total, total_due = v_total where id = v_id;

  perform set_config('app.acting_user_id', coalesce(p_user::text, ''), true);
  update trips set status = 'invoiced' where id = any(p_trips) and status = 'pod_received';

  return v_id;
end $function$;

revoke execute on function public.raise_monthly_invoice(uuid, date, uuid[], uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.raise_monthly_invoice(uuid, date, uuid[], uuid, uuid, date) to service_role;

-- cancel_invoice: puts back EVERY trip on the invoice (it used to look at
-- the first line only, which was enough while an invoice had one trip), and
-- counts a monthly invoice as a trip's final one.
create or replace function public.cancel_invoice (
  p_invoice uuid,
  p_reason  text,
  p_org     uuid default null,
  p_user    uuid default null
)
  returns void
  language plpgsql
  security definer
  set search_path to 'public'
  AS $function$
declare
  inv            invoices%rowtype;
  v_paid         numeric;
  v_trip_id      uuid;
  t              trips%rowtype;
  v_schedule_cid uuid;
  v_max_seq      int;
begin
  select * into inv from invoices where id = p_invoice;
  if not found then raise exception 'invoice not found'; end if;

  if p_org is not null then
    if inv.org_id <> p_org then
      raise exception 'not authorized for this organisation';
    end if;
  else
    if not exists (select 1 from memberships where org_id = inv.org_id and user_id = auth.uid()) then
      raise exception 'not a member of this organisation';
    end if;
  end if;

  if inv.status = 'cancelled' then
    raise exception 'invoice is already cancelled';
  end if;

  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'a reason is required to cancel an invoice';
  end if;

  select coalesce(sum(amount), 0) into v_paid from payments where invoice_id = p_invoice;
  if v_paid > 0 then
    raise exception 'cannot cancel — % % has already been recorded against this invoice', inv.currency, v_paid;
  end if;

  perform set_config('app.acting_user_id', coalesce(p_user::text, ''), true);

  update invoices
     set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason)
   where id = p_invoice;

  -- Undo the one side-effect raising had: a trip's final invoice moved it
  -- to 'invoiced'. For each trip on this invoice, once no live final
  -- invoice is left (the schedule's last milestone, a monthly invoice, or
  -- a pre-milestone 'delivery'/'full' one), put it back so it isn't stuck
  -- showing a status nothing backs.
  for v_trip_id in
    select distinct il.trip_id from invoice_lines il where il.invoice_id = p_invoice and il.trip_id is not null
  loop
    select * into t from trips where id = v_trip_id;

    if exists (select 1 from payment_milestones where org_id = t.org_id and customer_id = t.customer_id) then
      v_schedule_cid := t.customer_id;
    else
      v_schedule_cid := null;
    end if;

    select max(seq) into v_max_seq
      from payment_milestones
     where org_id = t.org_id
       and customer_id is not distinct from v_schedule_cid;

    if not exists (
      select 1
        from invoices i
        join invoice_lines il on il.invoice_id = i.id
       where il.trip_id = v_trip_id
         and i.status <> 'cancelled'
         and (i.invoice_type = 'monthly'
              or i.milestone_seq >= v_max_seq
              or (i.milestone_seq is null and i.invoice_type in ('delivery', 'full')))
    ) then
      update trips set status = 'pod_received'
       where id = v_trip_id and status = 'invoiced';
    end if;
  end loop;
end;
$function$;

revoke execute on function public.cancel_invoice(uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.cancel_invoice(uuid, text, uuid, uuid) to service_role;

-- Receivables: the month a monthly invoice covers, and how many trips it has.
create or replace view "public"."invoice_ar" with (security_invoker=on) AS  SELECT i.id,
    i.org_id,
    i.invoice_no,
    i.invoice_type,
    i.status,
    c.name AS customer,
    i.currency,
    i.total_due,
    COALESCE(p.paid, (0)::numeric) AS paid,
        CASE
            WHEN (i.status = 'cancelled'::public.invoice_status) THEN (0)::numeric
            ELSE (i.total_due - COALESCE(p.paid, (0)::numeric))
        END AS outstanding,
    i.issued_on,
    i.due_on,
        CASE
            WHEN (i.status = 'cancelled'::public.invoice_status) THEN 0
            WHEN ((i.due_on < cal.today) AND (i.total_due > COALESCE(p.paid, (0)::numeric))) THEN (cal.today - i.due_on)
            ELSE 0
        END AS days_overdue,
        CASE
            WHEN (i.status = 'cancelled'::public.invoice_status) THEN 'cancelled'::text
            WHEN (i.total_due <= COALESCE(p.paid, (0)::numeric)) THEN 'settled'::text
            WHEN (i.due_on >= cal.today) THEN 'current'::text
            WHEN ((cal.today - i.due_on) <= 30) THEN '1-30'::text
            WHEN ((cal.today - i.due_on) <= 60) THEN '31-60'::text
            ELSE '60+'::text
        END AS bucket,
    ( SELECT string_agg(t.trip_no, ', '::text) AS string_agg
           FROM (public.invoice_lines il
             JOIN public.trips t ON ((t.id = il.trip_id)))
          WHERE (il.invoice_id = i.id)) AS trips,
    i.cancelled_at,
    i.cancel_reason,
    i.period_start,
    i.period_end,
    ( SELECT count(DISTINCT il.trip_id) AS count
           FROM public.invoice_lines il
          WHERE (il.invoice_id = i.id)) AS trip_count
   FROM ((((public.invoices i
     JOIN public.customers c ON ((c.id = i.customer_id)))
     LEFT JOIN public.organizations o ON ((o.id = i.org_id)))
     CROSS JOIN LATERAL ( SELECT ((now() AT TIME ZONE COALESCE(o.time_zone, 'UTC'::text)))::date AS today) cal)
     LEFT JOIN LATERAL ( SELECT sum(pm.amount) AS paid
           FROM public.payments pm
          WHERE (pm.invoice_id = i.id)) p ON (true));

-- Cashbook: a payment names its invoice's trip only when the invoice has
-- one trip; a monthly invoice's payment is for all of them.
create or replace view public.cash_link_sources with (security_invoker = on) as
  select 'payment'::text              as source,
         p.id,
         p.org_id,
         p.cash_account_id,
         p.received_on                as occurred_on,
         'in'::public.cash_direction  as direction,
         p.amount                     as record_amount,
         p.currency                   as record_currency,
         p.cash_amount,
         'Customer payment'::text     as category,
         c.name                       as counterparty,
         null::text                   as description,
         p.reference,
         i.invoice_no                 as detail,
         null::text                   as paid_by,
         tr.id                        as trip_id,
         tr.trip_no,
         case when p.currency = 'USD' then p.amount end as amount_usd,
         p.created_at
    from public.payments p
    join public.invoices i on i.id = p.invoice_id
    left join public.customers c on c.id = i.customer_id
    left join lateral (
      select t.id, t.trip_no
        from public.invoice_lines l
        join public.trips t on t.id = l.trip_id
       where l.invoice_id = i.id
         and (select count(distinct l2.trip_id) from public.invoice_lines l2 where l2.invoice_id = i.id) = 1
       order by t.trip_no
       limit 1
    ) tr on true
  union all
  select 'trip_cost', tc.id, tc.org_id, tc.cash_account_id, tc.incurred_on, 'out'::public.cash_direction,
         tc.amount, tc.currency, tc.cash_amount, 'Trip cost', null, tc.description, tc.receipt_ref,
         tc.category::text, tc.paid_by, t.id, t.trip_no, tc.amount_usd, tc.created_at
    from public.trip_costs tc
    join public.trips t on t.id = tc.trip_id
   where tc.paid_by in ('office', 'agent', 'card')
  union all
  select 'allocation', a.id, a.org_id, a.cash_account_id, a.allocated_on, 'out'::public.cash_direction,
         a.amount, a.currency, a.cash_amount, 'Trip allocation', null, a.description, a.reference,
         null, null, t.id, t.trip_no, a.amount_usd, a.created_at
    from public.trip_allocations a
    join public.trips t on t.id = a.trip_id
  union all
  select 'truck_cost', k.id, k.org_id, k.cash_account_id, k.incurred_on, 'out'::public.cash_direction,
         k.amount, k.currency, k.cash_amount, 'Truck cost', tk.fleet_no, k.description, null,
         k.category::text, null, null, null, k.amount_usd, k.created_at
    from public.truck_costs k
    join public.trucks tk on tk.id = k.truck_id
   where k.category <> 'depreciation';
