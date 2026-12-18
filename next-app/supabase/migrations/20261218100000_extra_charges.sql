-- Extra charges: costs and detention not in the agreed freight, passed back
-- to the customer. Recorded on a trip (Cost docket -> Extra charges), each
-- waits for the customer's OK (agreed_at), then is invoiced: on an invoice
-- of their own for the trip (raise_charges_invoice), or, for a customer
-- billed monthly or bi-weekly, on their period's invoice
-- (raise_period_invoice's new p_charges).
--
-- An extra charge's invoice line has no trip_id -- it carries charge_id --
-- so everything that adds up what a trip's *freight* has been invoiced for
-- (raise_invoice, raise_period_invoice, the payment schedule's math) is
-- untouched. invoice_ar names the trip through the charge.

create table public.trip_charges (
  id          uuid primary key default extensions.uuid_generate_v4(),
  org_id      uuid not null references public.organizations(id) on delete cascade,
  trip_id     uuid not null references public.trips(id) on delete cascade,
  kind        text not null check (kind in ('detention', 'demurrage', 'storage', 'border_fees', 'escort', 'rerouting', 'other')),
  description text,
  quantity    numeric(12,3) not null default 1 check (quantity > 0),
  unit_price  numeric(14,2) not null check (unit_price > 0),
  amount      numeric(14,2) generated always as (round(quantity * unit_price, 2)) stored,
  currency    character(3) not null default 'USD',
  incurred_on date,
  place       text,
  -- The trip cost it passes on, when it does (a receipt behind it).
  cost_id     uuid references public.trip_costs(id) on delete set null,
  -- The customer's OK: when, who recorded it, and their reference (an
  -- email, a PO number).
  agreed_at   timestamptz,
  agreed_by   uuid,
  agreed_ref  text,
  invoice_id  uuid references public.invoices(id) on delete set null,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  constraint trip_charges_invoiced_agreed check (invoice_id is null or agreed_at is not null)
);

create index trip_charges_trip on public.trip_charges (org_id, trip_id);
create index trip_charges_invoice on public.trip_charges (invoice_id) where invoice_id is not null;

alter table public.trip_charges enable row level security;
revoke all on table public.trip_charges from anon, authenticated;

alter table public.invoice_lines
  add column charge_id uuid references public.trip_charges(id) on delete set null;

-- What an extra charge's invoice line says: "DEMO-2026-0063 — Detention:
-- 3 days waiting to offload, Kasumbalesa (14 Dec 2026)".
create or replace function public.charge_line_text(p_kind text, p_description text, p_place text, p_incurred date, p_trip_no text)
  returns text
  language sql
  immutable
  set search_path to ''
as $$
  select p_trip_no || ' — '
      || case p_kind
           when 'detention' then 'Detention'
           when 'demurrage' then 'Demurrage'
           when 'storage' then 'Storage'
           when 'border_fees' then 'Border fees'
           when 'escort' then 'Escort'
           when 'rerouting' then 'Re-routing'
           else 'Extra charge'
         end
      || coalesce(': ' || nullif(btrim(p_description), ''), '')
      || coalesce(', ' || nullif(btrim(p_place), ''), '')
      || coalesce(' (' || to_char(p_incurred, 'FMDD Mon YYYY') || ')', '');
$$;

revoke execute on function public.charge_line_text(text, text, text, date, text) from public, anon, authenticated;
grant execute on function public.charge_line_text(text, text, text, date, text) to service_role;

-- An invoice of a trip's agreed extra charges, a line each, in one
-- currency. Dated today unless another day is given, never in the future;
-- due after the customer's days to pay. The trip's status doesn't change.
create or replace function public.raise_charges_invoice (
  p_trip      uuid,
  p_charges   uuid[],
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
  t          trips%rowtype;
  ch         record;
  v_found    int;
  v_currency text;
  v_total    numeric(14,2) := 0;
  v_today    date;
  v_issued   date;
  v_days     int;
  v_no       text;
  v_id       uuid;
begin
  select * into t from trips where id = p_trip for update;
  if not found or t.org_id <> p_org then
    raise exception 'trip not found';
  end if;

  if p_charges is null or cardinality(p_charges) = 0 then
    raise exception 'pick at least one extra charge to invoice';
  end if;
  if cardinality(p_charges) <> (select count(distinct x) from unnest(p_charges) x) then
    raise exception 'an extra charge is listed twice';
  end if;

  -- Locked, so two people raising at the same moment can't bill one twice.
  perform 1 from trip_charges where id = any(p_charges) and org_id = p_org for update;
  select count(*) into v_found from trip_charges where id = any(p_charges) and trip_id = p_trip and org_id = p_org;
  if v_found <> cardinality(p_charges) then
    raise exception 'extra charge not found on this trip';
  end if;

  for ch in select * from trip_charges where id = any(p_charges) loop
    if ch.agreed_at is null then
      raise exception 'an extra charge isn''t agreed with the customer yet';
    end if;
    if ch.invoice_id is not null then
      raise exception 'an extra charge is already invoiced';
    end if;
    if v_currency is null then
      v_currency := ch.currency;
    elsif v_currency <> ch.currency then
      raise exception 'these charges are in different currencies (% and %) — invoice each currency separately', v_currency, ch.currency;
    end if;
    v_total := v_total + ch.amount;
  end loop;

  v_today := org_today(p_org);
  v_issued := coalesce(p_issued_on, v_today);
  if v_issued > v_today then
    raise exception 'the issue date can''t be later than today (%)', v_today;
  end if;

  select coalesce(payment_days, 0) into v_days from customers where id = t.customer_id;
  v_no := next_invoice_no(p_org);

  perform set_config('app.acting_user_id', coalesce(p_user::text, ''), true);
  insert into invoices (org_id, invoice_no, customer_id, status, invoice_type,
                        currency, subtotal, downpayment, total_due, issued_on, due_on, milestone_seq)
  values (p_org, v_no, t.customer_id, 'issued', 'extra_charges',
          v_currency, v_total, 0, v_total, v_issued, v_issued + v_days, null)
  returning id into v_id;

  insert into invoice_lines (org_id, invoice_id, trip_id, charge_id, description, quantity, unit_price)
  select p_org, v_id, null, ec.id,
         charge_line_text(ec.kind, ec.description, ec.place, ec.incurred_on, t.trip_no),
         ec.quantity, ec.unit_price
    from trip_charges ec
   where ec.id = any(p_charges)
   order by ec.incurred_on nulls last, ec.created_at;

  update trip_charges set invoice_id = v_id where id = any(p_charges);

  return v_id;
end $function$;

revoke execute on function public.raise_charges_invoice(uuid, uuid[], uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.raise_charges_invoice(uuid, uuid[], uuid, uuid, date) to service_role;

-- raise_period_invoice: the customer's agreed extra charges can go on it
-- too (p_charges, added last so existing calls still fit).
drop function public.raise_period_invoice(uuid, date, uuid[], uuid, uuid, date);

create or replace function public.raise_period_invoice (
  p_customer  uuid,
  p_start     date,
  p_trips     uuid[],
  p_org       uuid,
  p_user      uuid default null,
  p_issued_on date default null,
  p_charges   uuid[] default null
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
  v_cycle      text;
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
  ch           record;
begin
  select * into c from customers where id = p_customer;
  if not found or c.org_id <> p_org then
    raise exception 'customer not found';
  end if;
  v_cycle := case
    when c.billing in ('monthly', 'monthly_advance') then 'monthly'
    when c.billing in ('biweekly', 'biweekly_advance') then 'biweekly'
  end;
  if v_cycle is null then
    raise exception 'this customer is billed per trip — switch them to monthly or bi-weekly billing in Admin → Customers first';
  end if;

  -- The period: a month, or for bi-weekly the 1st-15th or the 16th to the
  -- month's end.
  if p_start is null
     or (v_cycle = 'monthly' and extract(day from p_start) <> 1)
     or (v_cycle = 'biweekly' and extract(day from p_start) not in (1, 16)) then
    raise exception 'pick the period to invoice';
  end if;
  v_end := case
    when v_cycle = 'biweekly' and extract(day from p_start) = 1 then p_start + 14
    else (date_trunc('month', p_start) + interval '1 month - 1 day')::date
  end;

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
      raise exception '% was delivered on %, after this period', t.trip_no, t.delivered_on;
    end if;
    if t.pod_received_at is null then
      raise exception '% has no POD yet — it can go on a later invoice once the POD is in', t.trip_no;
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

  -- The customer's extra charges picked to go on it: agreed with them, not
  -- invoiced yet, in the invoice's currency. Locked like the trips.
  if p_charges is not null and cardinality(p_charges) > 0 then
    if cardinality(p_charges) <> (select count(distinct x) from unnest(p_charges) x) then
      raise exception 'an extra charge is listed twice';
    end if;
    perform 1 from trip_charges where id = any(p_charges) and org_id = p_org for update;
    select count(*) into v_found
      from trip_charges ec join trips tr on tr.id = ec.trip_id
     where ec.id = any(p_charges) and ec.org_id = p_org and tr.customer_id = p_customer;
    if v_found <> cardinality(p_charges) then
      raise exception 'extra charge not found for this customer';
    end if;
    for ch in select * from trip_charges where id = any(p_charges) loop
      if ch.agreed_at is null then
        raise exception 'an extra charge isn''t agreed with the customer yet';
      end if;
      if ch.invoice_id is not null then
        raise exception 'an extra charge is already invoiced';
      end if;
      if ch.currency <> v_currency then
        raise exception 'an extra charge is in % and the trips in % — invoice it on its own', ch.currency, v_currency;
      end if;
    end loop;
  end if;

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
  values (p_org, v_no, p_customer, 'issued', v_cycle,
          v_currency, 0, 0, 0,
          v_issued, v_issued + coalesce(c.payment_days, 0),
          null, p_start, v_end)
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

  -- Then the extra charges, a line each, after the trips.
  if p_charges is not null and cardinality(p_charges) > 0 then
    insert into invoice_lines (org_id, invoice_id, trip_id, charge_id, description, quantity, unit_price)
    select p_org, v_id, null, ec.id,
           charge_line_text(ec.kind, ec.description, ec.place, ec.incurred_on, tr.trip_no),
           ec.quantity, ec.unit_price
      from trip_charges ec join trips tr on tr.id = ec.trip_id
     where ec.id = any(p_charges)
     order by tr.trip_no, ec.incurred_on nulls last, ec.created_at;
    update trip_charges set invoice_id = v_id where id = any(p_charges);
    select v_total + coalesce(sum(amount), 0) into v_total from trip_charges where id = any(p_charges);
  end if;

  update invoices set subtotal = v_total, total_due = v_total where id = v_id;

  perform set_config('app.acting_user_id', coalesce(p_user::text, ''), true);
  update trips set status = 'invoiced' where id = any(p_trips) and status = 'pod_received';

  return v_id;
end $function$;

revoke execute on function public.raise_period_invoice(uuid, date, uuid[], uuid, uuid, date, uuid[]) from public, anon, authenticated;
grant execute on function public.raise_period_invoice(uuid, date, uuid[], uuid, uuid, date, uuid[]) to service_role;

-- cancel_invoice: its extra charges go back to be invoiced again.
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

  -- Its extra charges go back to be invoiced again (still agreed).
  update trip_charges set invoice_id = null where invoice_id = p_invoice;

  -- Undo the one side-effect raising had: a trip's final invoice moved it
  -- to 'invoiced'. For each trip on this invoice, once no live final
  -- invoice is left (the schedule's last milestone, a period's invoice, or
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
         and (i.period_start is not null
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

-- invoice_ar: an invoice's trips (and how many) include the trips its extra
-- charges are for, so an Extra charges invoice names its trip.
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
    ( SELECT string_agg(DISTINCT t.trip_no, ', '::text ORDER BY t.trip_no) AS string_agg
           FROM ((public.invoice_lines il
             LEFT JOIN public.trip_charges ec ON ((ec.id = il.charge_id)))
             JOIN public.trips t ON ((t.id = COALESCE(il.trip_id, ec.trip_id))))
          WHERE (il.invoice_id = i.id)) AS trips,
    i.cancelled_at,
    i.cancel_reason,
    i.period_start,
    i.period_end,
    ( SELECT count(DISTINCT COALESCE(il.trip_id, ec.trip_id)) AS count
           FROM (public.invoice_lines il
             LEFT JOIN public.trip_charges ec ON ((ec.id = il.charge_id)))
          WHERE (il.invoice_id = i.id)) AS trip_count
   FROM ((((public.invoices i
     JOIN public.customers c ON ((c.id = i.customer_id)))
     LEFT JOIN public.organizations o ON ((o.id = i.org_id)))
     CROSS JOIN LATERAL ( SELECT ((now() AT TIME ZONE COALESCE(o.time_zone, 'UTC'::text)))::date AS today) cal)
     LEFT JOIN LATERAL ( SELECT sum(pm.amount) AS paid
           FROM public.payments pm
          WHERE (pm.invoice_id = i.id)) p ON (true));
