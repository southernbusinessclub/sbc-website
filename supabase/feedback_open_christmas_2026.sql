-- One-off: opens the Christmas 2026 round now, closing 11:59 pm Eastern on
-- Jan 10, 2027. Run only once the feature is live and approved.
-- The original plan moved the close to Jan 17 if the feature wasn't live by
-- Jan 3, so after Jan 3 this stops instead of guessing — decide, then edit.

do $$
begin
  if now() >= public.feedback_et_midnight('2027-01-04') then
    raise exception 'It is after Jan 3, 2027: confirm whether Christmas 2026 should close Jan 10 or Jan 17 before running this.';
  end if;

  insert into public.feedback_rounds (name, kind, school_year_start, term, opens_at, closes_at)
  values ('Christmas 2026', 'scheduled', 2026, 'christmas', now(), public.feedback_et_midnight('2027-01-11'));

  perform public.feedback_tick();
end;
$$;

select name,
       to_char(opens_at at time zone 'America/New_York', 'Mon DD, YYYY HH12:MI am') as opens_eastern,
       to_char((closes_at - interval '1 minute') at time zone 'America/New_York', 'Mon DD, YYYY HH12:MI am') as closes_eastern,
       (select count(*) from public.feedback_assignments a where a.round_id = r.id) as forms_assigned
from public.feedback_rounds r
where name = 'Christmas 2026';
