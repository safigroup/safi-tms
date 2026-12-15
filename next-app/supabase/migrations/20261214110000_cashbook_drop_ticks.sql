-- Cashbook: the statement-line ticks go, now that balance checks
-- (20261214100000_cashbook_balance_checks.sql) replace them and the app no
-- longer reads them. Only the demo company ever had any; its nightly
-- rebuild stopped making them in the previous migration.
--
-- cash_entries loses the two tick columns, so it's rebuilt as it was before
-- ticks (20261115120000_cashbook_link_tms.sql), along with the two views
-- that read it.

drop view public.cash_last_checks;
drop view public.cash_account_balances;
drop view public.cash_entries;
drop table public.cash_reconciliations;

-- Every line of every account's statement: manual entries and transfers,
-- plus the TMS records placed in an account. amount is always in the
-- account's own currency; record_amount/record_currency keep the original
-- when that differs.
create view public.cash_entries with (security_invoker = on) as
  select t.id,
         t.org_id,
         t.account_id,
         t.occurred_on,
         t.direction,
         t.amount,
         t.category,
         t.counterparty,
         t.description,
         t.reference,
         t.transfer_id,
         'manual'::text      as source,
         null::text          as detail,
         null::text          as paid_by,
         null::uuid          as trip_id,
         null::text          as trip_no,
         null::numeric       as record_amount,
         null::character(3)  as record_currency,
         t.amount_usd,
         t.created_at
    from public.cash_transactions t
  union all
  select s.id, s.org_id, s.cash_account_id, s.occurred_on, s.direction,
         coalesce(s.cash_amount, s.record_amount), s.category, s.counterparty, s.description, s.reference,
         null, s.source, s.detail, s.paid_by, s.trip_id, s.trip_no,
         s.record_amount, s.record_currency, s.amount_usd, s.created_at
    from public.cash_link_sources s
   where s.cash_account_id is not null;

create view public.cash_account_balances with (security_invoker = on) as
  select a.id as account_id,
         a.org_id,
         a.opening_balance + coalesce(sum(case when e.direction = 'in' then e.amount else -e.amount end), 0) as balance,
         max(e.occurred_on) as last_entry_on
    from public.cash_accounts a
    left join public.cash_entries e on e.account_id = a.id
   group by a.id;

create view public.cash_last_checks with (security_invoker = on) as
  select distinct on (c.account_id)
         c.account_id,
         c.org_id,
         c.id,
         c.checked_on,
         c.counted,
         c.counted - (a.opening_balance
                      + coalesce((select sum(case when e.direction = 'in' then e.amount else -e.amount end)
                                    from public.cash_entries e
                                   where e.account_id = c.account_id and e.occurred_on <= c.checked_on), 0)) as difference
    from public.cash_balance_checks c
    join public.cash_accounts a on a.id = c.account_id
   order by c.account_id, c.checked_on desc, c.created_at desc;

-- The cashbook is owner/admin/finance only, enforced in the app's
-- /api/cashbook routes, which read with the service role.
revoke all on table public.cash_entries, public.cash_account_balances, public.cash_last_checks from public, anon, authenticated;
grant select on table public.cash_entries, public.cash_account_balances, public.cash_last_checks to service_role;
