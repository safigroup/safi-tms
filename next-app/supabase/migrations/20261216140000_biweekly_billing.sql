-- Bi-weekly billing, alongside monthly (20261216120000_monthly_billing):
-- a customer can be billed twice a month, for the trips delivered from the
-- 1st to the 15th and from the 16th to the month's end, either everything
-- at the period's end or with each trip's advance still invoiced on its own.
--
--   customers.billing  + biweekly, biweekly_advance
--
-- raise_period_invoice() raises one invoice for any period -- a month for
-- monthly customers, a half month for bi-weekly ones -- with invoice_type
-- 'monthly' or 'biweekly'. raise_monthly_invoice() stays, as a call to it,
-- for the app version released before this one; nothing else uses it.

alter table public.customers drop constraint customers_billing_check;
alter table public.customers
  add constraint customers_billing_check
  check (billing in ('per_trip', 'monthly', 'monthly_advance', 'biweekly', 'biweekly_advance'));

-- raise_invoice: refuses what any period-billed customer bills by period.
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

  -- Customers billed by period (monthly or bi-weekly) have their trips put
  -- on one invoice a period (raise_period_invoice). 'monthly'/'biweekly'
  -- bill everything there; the '_advance' ones still take advances --
  -- milestones that don't need the POD -- trip by trip, and leave the rest
  -- to the period's invoice.
  select billing into v_billing from customers where id = t.customer_id;
  if v_billing in ('monthly', 'biweekly') then
    raise exception 'this customer is billed % — invoice the trip from Billing → By period',
      case v_billing when 'monthly' then 'monthly' else 'bi-weekly' end;
  elsif v_billing in ('monthly_advance', 'biweekly_advance') and v_requires_pod then
    raise exception 'this customer''s balance is billed % — invoice it from Billing → By period',
      case v_billing when 'monthly_advance' then 'monthly' else 'bi-weekly' end;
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

-- One invoice for a customer billed by period: the trips picked (from
-- Billing -> By period), each billed for whatever of its revenue isn't
-- invoiced yet (so after an advance, the balance). Every trip must be the
-- customer's, delivered on or before the period's last day, with its POD in
-- hand, and in one currency. Dated the period's last day unless another day
-- is given -- never in the future, never before a POD on it was received.
-- Trips waiting on this as their final invoice move to 'invoiced'.
create or replace function public.raise_period_invoice (
  p_customer  uuid,
  p_start     date,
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

  update invoices set subtotal = v_total, total_due = v_total where id = v_id;

  perform set_config('app.acting_user_id', coalesce(p_user::text, ''), true);
  update trips set status = 'invoiced' where id = any(p_trips) and status = 'pod_received';

  return v_id;
end $function$;

revoke execute on function public.raise_period_invoice(uuid, date, uuid[], uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.raise_period_invoice(uuid, date, uuid[], uuid, uuid, date) to service_role;

create or replace function public.raise_monthly_invoice (
  p_customer  uuid,
  p_month     date,
  p_trips     uuid[],
  p_org       uuid,
  p_user      uuid default null,
  p_issued_on date default null
)
  returns uuid
  language sql
  security definer
  set search_path to 'public'
  AS $function$
  select public.raise_period_invoice(p_customer, p_month, p_trips, p_org, p_user, p_issued_on);
$function$;

revoke execute on function public.raise_monthly_invoice(uuid, date, uuid[], uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.raise_monthly_invoice(uuid, date, uuid[], uuid, uuid, date) to service_role;

-- cancel_invoice: any period's invoice (monthly or bi-weekly) counts as a
-- trip's final one.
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
