-- Weeks start on Sunday from 2027-01-03. Earlier weeks stay Monday to Sunday, so
-- only rows already dated on a later Monday move back a day. Safe to run again.
update public.habit_revisions set valid_from = valid_from - 1
 where valid_from >= date '2027-01-04' and extract(isodow from valid_from) = 1;
