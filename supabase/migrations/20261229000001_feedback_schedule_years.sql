-- Leadership feedback dates panel: shows this school year (a new one starts
-- in August) and next year, each with all three windows.
--
-- A window can be entered after its break has ended (e.g. Fall 2026). Such a
-- window is stored for the record but inactive: it never gets a round, so it
-- can't open, send email or block confirming the year's other windows.
-- A window whose dates include today is still refused — saving it would
-- open a round straight away. Saving only touches the windows that changed,
-- so fixing a past window never cancels an already-confirmed future round.

begin;

-- 'past' once the break has ended, 'current' while today is inside the
-- window, otherwise 'upcoming'. Days are Eastern.
create or replace function public.feedback_window_state(p_opens date, p_closes date)
returns text
language sql
stable
as $$
  select case
    when p_closes < (now() at time zone 'America/New_York')::date then 'past'
    when p_opens <= (now() at time zone 'America/New_York')::date then 'current'
    else 'upcoming'
  end;
$$;

-- The school year in progress: 2026 for Aug 2026 through Jul 2027.
create or replace function public.feedback_current_school_year()
returns smallint
language sql
stable
as $$
  select extract(year from (now() at time zone 'America/New_York') - interval '7 months')::smallint;
$$;

-- Every window of this school year and next, for leaders: six rows, one per
-- (year, term), filled from saved dates or, failing that, the round itself.
drop function public.feedback_schedule();
create function public.feedback_schedule()
returns table (
  school_year_start smallint,
  term text,
  opens_on date,
  break_starts_on date,
  closes_on date,
  -- 'empty', or the window's state: 'past', 'current', 'upcoming'.
  state text,
  -- The window's round, if it has one: 'scheduled', 'open' or 'closed'.
  round_status text,
  confirmed boolean
)
language sql
security definer
set search_path = public
stable
as $$
  select y.y, t.term,
         coalesce(w.opens_on, (fr.opens_at at time zone 'America/New_York')::date),
         w.break_starts_on,
         coalesce(w.closes_on, ((fr.closes_at - interval '1 minute') at time zone 'America/New_York')::date),
         case
           when w.opens_on is null and fr.id is null then 'empty'
           else public.feedback_window_state(
             coalesce(w.opens_on, (fr.opens_at at time zone 'America/New_York')::date),
             coalesce(w.closes_on, ((fr.closes_at - interval '1 minute') at time zone 'America/New_York')::date))
         end,
         case
           when fr.id is null then null
           when fr.opens_at > now() then 'scheduled'
           when fr.closes_at > now() then 'open'
           else 'closed'
         end,
         c.school_year_start is not null
  from (select public.feedback_current_school_year() + n as y from generate_series(0, 1) n) y
  cross join (values (1, 'fall'), (2, 'christmas'), (3, 'spring')) t (ord, term)
  left join public.feedback_windows w on w.school_year_start = y.y and w.term = t.term
  left join public.feedback_rounds fr on fr.school_year_start = y.y and fr.term = t.term
  left join public.feedback_year_confirmations c on c.school_year_start = y.y
  where public.is_leader()
  order by y.y, t.ord;
$$;

-- Saves the windows of this school year or next. Per window:
-- - a window whose round has already opened can't change;
-- - all three dates blank clears it (and any round it hadn't opened yet);
-- - a window including today is refused, since it would open at once;
-- - a past window is just stored, inactive;
-- - an upcoming window that changed drops its unopened round, and the year
--   needs confirming again before it opens.
create or replace function public.save_feedback_schedule(p_school_year_start integer, p_windows jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  w jsonb;
  v_term text;
  v_opens date;
  v_break date;
  v_closes date;
  v_state text;
  prev public.feedback_windows;
  term_name text;
  saved text[] := '{}';
  year_label text := p_school_year_start || '–' || right((p_school_year_start + 1)::text, 2);
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can edit the feedback schedule.';
  end if;
  if p_school_year_start not in (public.feedback_current_school_year(), public.feedback_current_school_year() + 1) then
    raise exception 'Dates can only be set for this school year or next.';
  end if;

  for w in select * from jsonb_array_elements(p_windows) loop
    v_term := w ->> 'term';
    if v_term not in ('fall', 'christmas', 'spring') then
      raise exception 'Unknown window.';
    end if;
    term_name := initcap(v_term);
    if exists (select 1 from public.feedback_rounds fr
               where fr.school_year_start = p_school_year_start and fr.term = v_term and fr.opens_at <= now()) then
      continue;
    end if;
    select * into prev from public.feedback_windows fw
    where fw.school_year_start = p_school_year_start and fw.term = v_term;

    v_opens := nullif(w ->> 'opens_on', '')::date;
    v_break := nullif(w ->> 'break_starts_on', '')::date;
    v_closes := nullif(w ->> 'closes_on', '')::date;

    if v_opens is null and v_break is null and v_closes is null then
      if prev.term is not null then
        delete from public.feedback_windows fw where fw.school_year_start = p_school_year_start and fw.term = v_term;
        delete from public.feedback_rounds fr
        where fr.school_year_start = p_school_year_start and fr.term = v_term and fr.opens_at > now();
        saved := saved || format('cleared %s', term_name);
      end if;
      continue;
    end if;
    if v_opens is null or v_break is null or v_closes is null then
      raise exception 'Fill in all three % dates, or clear all three.', term_name;
    end if;
    if v_opens > v_break - 14 then
      raise exception 'The % round must open at least two weeks before the break starts.', term_name;
    end if;
    if v_break > v_closes then
      raise exception 'The % break must end on or after the day it starts.', term_name;
    end if;
    if v_opens < make_date(p_school_year_start, 7, 1) or v_closes > make_date(p_school_year_start + 1, 7, 31) then
      raise exception '% dates must fall within the % school year.', term_name, year_label;
    end if;

    if prev.term is not null and (prev.opens_on, prev.break_starts_on, prev.closes_on) = (v_opens, v_break, v_closes) then
      continue;
    end if;

    v_state := public.feedback_window_state(v_opens, v_closes);
    if v_state = 'current' then
      raise exception 'The % dates include today, so the round would open right away. Pick dates in the past or the future.', term_name;
    end if;

    insert into public.feedback_windows (school_year_start, term, opens_on, break_starts_on, closes_on)
    values (p_school_year_start, v_term, v_opens, v_break, v_closes)
    on conflict (school_year_start, term) do update
      set opens_on = excluded.opens_on, break_starts_on = excluded.break_starts_on, closes_on = excluded.closes_on;

    -- Any round this window had but hadn't opened is now out of date.
    delete from public.feedback_rounds fr
    where fr.school_year_start = p_school_year_start and fr.term = v_term and fr.opens_at > now();
    if v_state = 'upcoming' then
      delete from public.feedback_year_confirmations c where c.school_year_start = p_school_year_start;
    end if;
    saved := saved || format('%s %s–%s%s', term_name, to_char(v_opens, 'Mon DD'), to_char(v_closes, 'Mon DD'),
                             case when v_state = 'past' then ' (past, inactive)' else '' end);
  end loop;

  if exists (
    select 1 from public.feedback_windows a join public.feedback_windows b
      on a.school_year_start = b.school_year_start and a.term <> b.term
    where a.school_year_start = p_school_year_start
      and daterange(a.opens_on, a.closes_on, '[]') && daterange(b.opens_on, b.closes_on, '[]')
  ) then
    raise exception 'Feedback windows in the same year cannot overlap.';
  end if;

  if cardinality(saved) > 0 then
    insert into public.leadership_change_log (changed_by, what)
    values (public.current_member_id(), format('Saved %s feedback dates: %s', year_label, array_to_string(saved, '; ')));
  end if;
end;
$$;

-- Confirms a year: every upcoming window without a round gets one. Past
-- windows are skipped (they never open), and an empty window just has no
-- round. A saved window that has since reached today is refused, since
-- confirming it would open a round straight away.
create or replace function public.confirm_feedback_schedule(p_school_year_start integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  stale text;
  year_label text := p_school_year_start || '–' || right((p_school_year_start + 1)::text, 2);
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can confirm the feedback schedule.';
  end if;
  if p_school_year_start not in (public.feedback_current_school_year(), public.feedback_current_school_year() + 1) then
    raise exception 'Only this school year or next can be confirmed.';
  end if;

  select string_agg(initcap(w.term), ', ') into stale
  from public.feedback_windows w
  where w.school_year_start = p_school_year_start
    and public.feedback_window_state(w.opens_on, w.closes_on) = 'current'
    and not exists (select 1 from public.feedback_rounds fr
                    where fr.school_year_start = w.school_year_start and fr.term = w.term);
  if stale is not null then
    raise exception 'The % dates now include today, so confirming would open it right away. Update or clear them first.', stale;
  end if;

  begin
    insert into public.feedback_rounds (name, kind, school_year_start, term, opens_at, closes_at)
    select
      initcap(w.term) || ' ' || extract(year from w.break_starts_on),
      'scheduled', w.school_year_start, w.term,
      public.feedback_et_midnight(w.opens_on),
      public.feedback_et_midnight(w.closes_on + 1)
    from public.feedback_windows w
    where w.school_year_start = p_school_year_start
      and public.feedback_window_state(w.opens_on, w.closes_on) = 'upcoming'
      and not exists (select 1 from public.feedback_rounds fr
                      where fr.school_year_start = w.school_year_start and fr.term = w.term);
  exception when exclusion_violation then
    raise exception 'One of these windows overlaps a round that is already scheduled or open.';
  end;

  if not exists (select 1 from public.feedback_year_confirmations c where c.school_year_start = p_school_year_start) then
    insert into public.feedback_year_confirmations (school_year_start, confirmed_by)
    values (p_school_year_start, public.current_member_id());
    insert into public.leadership_change_log (changed_by, what)
    values (public.current_member_id(), format('Confirmed the %s feedback dates', year_label));
  end if;
end;
$$;

revoke execute on function
  public.feedback_window_state(date, date), public.feedback_current_school_year(), public.feedback_schedule(),
  public.save_feedback_schedule(integer, jsonb), public.confirm_feedback_schedule(integer)
from public, anon, authenticated;
grant execute on function
  public.feedback_schedule(), public.save_feedback_schedule(integer, jsonb), public.confirm_feedback_schedule(integer)
to authenticated;

commit;
