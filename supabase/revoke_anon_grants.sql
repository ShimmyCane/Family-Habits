-- ============================================================================
-- Remove the anon (signed-out) table grants. NOT yet applied.
-- Target project: twvqvutrcobedvuhnzxq ("Family")
--
-- habits_schema.sql revokes these, but the live database still holds them
-- (checked 2027-01-01). Row level security already blocks signed-out access, so
-- this is a second lock on the same door. Afterwards a signed-out request gets
-- "permission denied" instead of an empty list. family_members is also read by
-- other apps, which all have to be signed in to see rows today.
--
-- Safe to run more than once.
-- ============================================================================

revoke all on public.family_members, public.habits, public.habit_completions, public.allowance_settings from anon;
