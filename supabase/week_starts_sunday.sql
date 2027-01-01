-- Weeks now run Sunday to Saturday. Move the stored Monday week dates back one day
-- so overrides, reflections, task changes and reward weeks stay with their week.
-- A copy of each table is kept in the private schema "backup". Runs once: after
-- it, no row is dated on a Monday.
create schema if not exists backup;
revoke all on schema backup from anon, authenticated;
create table if not exists backup.habit_revisions_20270101 as select * from public.habit_revisions;
create table if not exists backup.week_overrides_20270101 as select * from public.week_overrides;
create table if not exists backup.family_reflections_20270101 as select * from public.family_reflections;
create table if not exists backup.reward_awards_20270101 as select * from public.reward_awards;

update public.habit_revisions set valid_from = valid_from - 1 where extract(isodow from valid_from) = 1;
update public.week_overrides set week_start = week_start - 1 where extract(isodow from week_start) = 1;
update public.family_reflections set week_start_date = week_start_date - 1 where extract(isodow from week_start_date) = 1;
update public.reward_awards set period_start = period_start - 1, period_end = period_end - 1
 where extract(isodow from period_start) = 1;
