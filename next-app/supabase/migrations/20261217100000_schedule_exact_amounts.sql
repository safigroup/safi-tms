-- Payment schedules bill the amounts typed in Admin, not their rounded
-- percentages. Admins type each milestone's amount; only a percentage
-- rounded to 2 decimals was used for billing, so a trip whose freight was
-- the schedule's total came out a few cents off what was typed -- e.g.
-- 6,000 / 1,600 / 3,000 of 10,600 billed 5,999.60 / 1,599.54 / 3,000.86.
--
-- raise_invoice now works a milestone's share out from the amounts when
-- every row of the schedule has one (freight x amounts so far / all the
-- amounts, rounded once), and from the percentages otherwise. Invoices
-- already raised keep their amounts; the next milestone on a trip still
-- bills what's left of its share, so each trip's total stays its freight.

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
  v_cum_amt      numeric;
  v_total_amt    numeric;
  v_has_amounts  boolean;
  v_target       numeric(14,2);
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

  -- Amount is the trip's share of its freight through this milestone minus
  -- whatever has already been invoiced for the trip -- the same rounding-
  -- drift-guard trick the old "delivery = whatever's left" logic used,
  -- generalized so the schedule's last milestone always absorbs any
  -- remainder. This is also what catches a duplicate/already-invoiced
  -- milestone (v_amount comes out <= 0), correctly, even across a schedule
  -- that was edited after some of the trip's milestones were already
  -- invoiced.
  --
  -- The share comes from the amounts typed in Admin when every row has one:
  -- freight x (amounts through this milestone / all the amounts), rounded
  -- once, so a trip whose freight is the schedule's total is billed exactly
  -- the amounts typed. The stored percentages are rounded to 2 decimals
  -- (6,000 of 10,600 is 56.60%, which bills 5,999.60), so they're only the
  -- fallback, for schedules saved before amounts existed.
  select coalesce(sum(pct) filter (where seq <= p_seq), 0),
         sum(amount) filter (where seq <= p_seq),
         sum(amount),
         bool_and(amount is not null and amount > 0)
    into v_cum_pct, v_cum_amt, v_total_amt, v_has_amounts
    from payment_milestones
   where org_id = t.org_id
     and customer_id is not distinct from v_schedule_cid;

  select coalesce(sum(il.line_total), 0) into v_already
    from invoices i
    join invoice_lines il on il.invoice_id = i.id
   where il.trip_id = p_trip
     and i.status <> 'cancelled';

  v_target := case
    when v_has_amounts and v_total_amt > 0 then round(t.revenue_amount * v_cum_amt / v_total_amt, 2)
    else round(t.revenue_amount * v_cum_pct / 100, 2)
  end;
  v_amount := v_target - v_already;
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
