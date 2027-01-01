-- ============================================================================
-- Monthly allowance interest: settings table, function and cron job.
-- Target project: twvqvutrcobedvuhnzxq ("Family")
--
-- A copy of what runs in the live database (read 2027-01-01 with
-- pg_get_functiondef and cron.job), saved so it is not only in the database.
-- The Allowances app reads and changes the rate. No rate is seeded here: set one
-- in the app, or the function raises an error.
--
-- Safe to run more than once. Needs allowances_migration.sql and
-- app_registry.sql first.
-- ============================================================================

create extension if not exists pg_cron;

create table if not exists public.allowance_settings (
    key        text primary key,
    value      numeric not null check (value >= 0),
    updated_at timestamptz not null default timezone('utc', now())
);

alter table public.allowance_settings enable row level security;

drop policy if exists "Authenticated can manage allowance_settings" on public.allowance_settings;
create policy "Authenticated can manage allowance_settings"
    on public.allowance_settings for all to authenticated using (true) with check (true);

CREATE OR REPLACE FUNCTION public.allowance_post_monthly_interest(p_month date DEFAULT NULL::date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    v_month date := coalesce(p_month, (date_trunc('month', now() at time zone 'utc') - interval '1 month')::date);
    v_start timestamptz := v_month::timestamp at time zone 'utc';
    v_end timestamptz := (v_month + interval '1 month')::timestamp at time zone 'utc';
    v_rate numeric;
    k record;
    t record;
    v_bal numeric;
    v_at timestamptz;
    v_weighted numeric;
    v_avg numeric;
    v_amt numeric;
    v_count integer := 0;
begin
    select value into v_rate from public.allowance_settings where key = 'monthly_interest_rate';
    if v_rate is null then
        raise exception 'allowance_settings.monthly_interest_rate is not set';
    end if;

    for k in select name from public.family_members where role = 'kid' order by display_order loop
        continue when exists (
            select 1 from public.allowance_transactions
            where member_name = k.name and type = 'interest' and occurred_at >= v_start and occurred_at < v_end
        );

        v_bal := coalesce((
            select sum(case when type = 'withdrawal' then -amount else amount end)
            from public.allowance_transactions where member_name = k.name and occurred_at < v_start
        ), 0);

        -- Each balance holds until the next transaction; weight by seconds held.
        v_at := v_start;
        v_weighted := 0;
        for t in
            select occurred_at, type, amount from public.allowance_transactions
            where member_name = k.name and occurred_at >= v_start and occurred_at < v_end
            order by occurred_at
        loop
            v_weighted := v_weighted + v_bal * extract(epoch from (t.occurred_at - v_at));
            v_at := t.occurred_at;
            v_bal := v_bal + case when t.type = 'withdrawal' then -t.amount else t.amount end;
        end loop;
        v_weighted := v_weighted + v_bal * extract(epoch from (v_end - v_at));
        v_avg := v_weighted / extract(epoch from (v_end - v_start));

        v_amt := greatest(round(v_avg * v_rate / 100, 2), 0);

        insert into public.allowance_transactions (member_name, type, amount, note, occurred_at)
        values (k.name, 'interest', v_amt,
                'Monthly interest ' || trim_scale(v_rate) || '% on average balance',
                v_end - interval '12 hours');
        v_count := v_count + 1;
    end loop;

    return v_count;
end;
$function$;

-- Only the database owner and the service role may run it, as in the live project
revoke execute on function public.allowance_post_monthly_interest(date) from public, anon, authenticated;
grant execute on function public.allowance_post_monthly_interest(date) to postgres, service_role;

-- 00:05 UTC on the 1st, for the month just ended. Re-using the name replaces the job.
select cron.schedule('allowances-monthly-interest', '5 0 1 * *',
                     'select public.allowance_post_monthly_interest();');

insert into public.app_table_registry (app, object_name, object_type, access, description, repo) values
('allowances', 'allowance_settings', 'table', 'owner', 'Shared settings. monthly_interest_rate is the interest % the job pays each month.', 'Allowances'),
('allowances', 'allowance_post_monthly_interest', 'function', 'owner', 'Posts one interest row per kid for a month. Run by pg_cron job allowances-monthly-interest on the 1st (00:05 UTC).', 'Allowances')
on conflict (app, object_name) do nothing;
