-- ============================================================================
-- Fix for public.allowance_post_monthly_interest. NOT yet applied.
-- Target project: twvqvutrcobedvuhnzxq ("Family")
--
-- When a child's interest rounds to 0.00 (no money that month, or a rate of 0),
-- the function tries to insert an amount of 0. allowance_transactions only
-- accepts interest above 0, so the insert fails and no child is paid that month.
-- This version skips a zero payment. Nothing else changes.
-- Run after allowance_interest_job.sql. Safe to run more than once. If
-- allowance_interest_job.sql is run again later, run this again too.
-- ============================================================================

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

        -- The ledger refuses a zero amount; without this, one child with nothing
        -- to earn would stop the run for every child.
        continue when v_amt <= 0;

        insert into public.allowance_transactions (member_name, type, amount, note, occurred_at)
        values (k.name, 'interest', v_amt,
                'Monthly interest ' || trim_scale(v_rate) || '% on average balance',
                v_end - interval '12 hours');
        v_count := v_count + 1;
    end loop;

    return v_count;
end;
$function$;
