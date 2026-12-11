-- Driver salaries as a truck's owning cost: paid whether the truck is on
-- the road or waiting for a load, like its insurance or licences. A
-- salary is a truck cost of its own type that names the driver and the
-- month it pays for; it's dated the day it was paid, so the cashbook
-- statement matches the bank. A driver switched to another truck during
-- the month has the salary split between the trucks, one row each.
alter type public.truck_cost_category add value if not exists 'driver_salary';

alter table public.truck_costs
  add column driver_id uuid references public.drivers(id) on delete set null,
  add column salary_month date
    constraint truck_costs_salary_month_first_day check (salary_month is null or extract(day from salary_month) = 1);

create index truck_costs_org_id_salary_month_idx on public.truck_costs (org_id, salary_month) where salary_month is not null;
