-- Leadership feedback: officers review the President and VPs in timed rounds.
--
-- Who reviews whom and what they're asked come from officer positions
-- (20261228000001_officer_positions.sql) plus two tables the President and
-- VPs edit on the Leadership feedback page: feedback_questions and
-- feedback_review_pairs. A round snapshots both when it opens. An edit can
-- still change the open round until its first response, never after.
--
-- Anonymity model: feedback_responses has no reviewer id, email, role or
-- timestamp. A response and its assignment's "submitted" flag are written in
-- the same transaction, which would leave them sharing a Postgres
-- transaction id (xmin) — so every submit, and again every round close,
-- deletes and reinserts the round's responses and assignments in random
-- order (feedback_scramble_round). Afterwards all of them share one xmin and
-- their physical order says nothing about submission order. See the README
-- section "Leadership feedback" for the traces that remain.
--
-- Every table below has RLS on with no policies; the app only reaches them
-- through the security-definer functions further down.

begin;

-- ---------------------------------------------------------------------------
-- Configuration (edited by the President and VPs)
-- ---------------------------------------------------------------------------

-- leader_position null: asked about every leader. Otherwise asked only about
-- whoever holds that (leading) position, after the shared questions.
create table public.feedback_questions (
  id uuid primary key default gen_random_uuid(),
  leader_position text references public.officer_positions (key) on delete cascade,
  text text not null check (char_length(text) between 1 and 200),
  sort smallint not null default 0
);

create table public.feedback_review_pairs (
  reviewer_position text not null references public.officer_positions (key) on delete cascade,
  leader_position text not null references public.officer_positions (key) on delete cascade,
  primary key (reviewer_position, leader_position),
  check (reviewer_position <> leader_position)
);

-- ---------------------------------------------------------------------------
-- Yearly schedule: three windows per school year, entered and confirmed by a
-- leader. school_year_start 2027 = the 2027–28 school year.
-- ---------------------------------------------------------------------------
create table public.feedback_windows (
  school_year_start smallint not null,
  term text not null check (term in ('fall', 'christmas', 'spring')),
  opens_on date not null,
  break_starts_on date not null,
  closes_on date not null, -- the last day of the break
  primary key (school_year_start, term),
  check (opens_on <= break_starts_on - 14),
  check (break_starts_on <= closes_on)
);

create table public.feedback_year_confirmations (
  school_year_start smallint primary key,
  confirmed_at timestamptz not null default now(),
  confirmed_by uuid references public.members (id) on delete set null
);

-- ---------------------------------------------------------------------------
-- Rounds. A round is open while opens_at <= now() < closes_at — there's no
-- status column to drift. The exclusion constraint means two rounds can
-- never overlap, which is what enforces "only one round open at a time" and
-- "an extra round can't run into a scheduled one".
-- ---------------------------------------------------------------------------
create table public.feedback_rounds (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null check (kind in ('scheduled', 'extra')),
  school_year_start smallint,
  term text check (term in ('fall', 'christmas', 'spring')),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  -- Set once feedback_open_due_rounds() has snapshotted leaders/assignments.
  materialized_at timestamptz,
  -- Set once the closed round's rows have had their final scramble.
  scrambled_at timestamptz,
  check (closes_at > opens_at),
  check (kind <> 'extra' or closes_at <= opens_at + interval '14 days'),
  unique (school_year_start, term),
  exclude using gist (tstzrange(opens_at, closes_at) with &&)
);

-- Who was reviewed in a round, in which role, and the exact questions asked
-- — a snapshot, so later role or question edits never rewrite a past round.
-- leader_label follows renames of the role while the round is open
-- (feedback_sync_open_round_titles) and then keeps the title the person had.
-- Results follow leader_member_id: the person, not the role.
create table public.feedback_round_leaders (
  round_id uuid not null references public.feedback_rounds (id) on delete restrict,
  leader_member_id uuid not null references public.members (id) on delete restrict,
  leader_position text references public.officer_positions (key) on update cascade on delete set null,
  leader_label text not null,
  questions text[] not null check (array_length(questions, 1) between 1 and 40),
  primary key (round_id, leader_member_id)
);

create table public.feedback_assignments (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null,
  reviewer_member_id uuid not null references public.members (id) on delete restrict,
  leader_member_id uuid not null,
  submitted boolean not null default false,
  unique (round_id, reviewer_member_id, leader_member_id),
  foreign key (round_id, leader_member_id)
    references public.feedback_round_leaders (round_id, leader_member_id) on delete restrict,
  check (reviewer_member_id <> leader_member_id)
);

create table public.feedback_responses (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null,
  leader_member_id uuid not null,
  -- One per question, in the round's order; 1-5, or 0 for "Not sure".
  ratings smallint[] not null,
  keep_doing text,
  start_doing text,
  change_or_stop text,
  foreign key (round_id, leader_member_id)
    references public.feedback_round_leaders (round_id, leader_member_id) on delete restrict,
  check (array_length(ratings, 1) between 1 and 40 and array_position(ratings, null) is null
         and 0 <= all (ratings) and 5 >= all (ratings)),
  check (char_length(keep_doing) <= 2000 and char_length(start_doing) <= 2000
         and char_length(change_or_stop) <= 2000)
);

-- Idempotency for the mailer: one row per email batch already sent.
-- Keys look like 'round:<id>:opened', 'round:<id>:reminder',
-- 'schedule:2027:2027-08-01'. Never holds answers.
create table public.feedback_email_log (
  key text primary key,
  sent_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Lock everything down: RLS on, no policies, no table grants. The only way
-- in for a signed-in user is the functions below.
-- ---------------------------------------------------------------------------
alter table public.feedback_questions enable row level security;
alter table public.feedback_review_pairs enable row level security;
alter table public.feedback_windows enable row level security;
alter table public.feedback_year_confirmations enable row level security;
alter table public.feedback_rounds enable row level security;
alter table public.feedback_round_leaders enable row level security;
alter table public.feedback_assignments enable row level security;
alter table public.feedback_responses enable row level security;
alter table public.feedback_email_log enable row level security;

revoke all on
  public.feedback_questions, public.feedback_review_pairs, public.feedback_windows,
  public.feedback_year_confirmations, public.feedback_rounds, public.feedback_round_leaders,
  public.feedback_assignments, public.feedback_responses, public.feedback_email_log
from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Integrity guards that hold even for security-definer code.
-- ---------------------------------------------------------------------------

-- Once a round has opened its window can only shrink (closing early when
-- everyone has submitted), and once it has closed the only change allowed is
-- recording its final scramble — so a closed round can never be reopened.
create or replace function public.feedback_rounds_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.opens_at <= now() then
      raise exception 'A round that has opened cannot be deleted.';
    end if;
    return old;
  end if;

  if old.closes_at <= now() then
    if (new.id, new.name, new.kind, new.school_year_start, new.term, new.opens_at, new.closes_at, new.materialized_at)
       is distinct from
       (old.id, old.name, old.kind, old.school_year_start, old.term, old.opens_at, old.closes_at, old.materialized_at) then
      raise exception 'A closed round cannot be changed or reopened.';
    end if;
  elsif old.opens_at <= now() then
    if new.id <> old.id or new.opens_at <> old.opens_at or new.kind <> old.kind or new.name <> old.name
       or new.closes_at > old.closes_at or new.closes_at < now() - interval '1 minute' then
      raise exception 'An open round can only close early, never move or extend.';
    end if;
  end if;
  return new;
end;
$$;

create trigger feedback_rounds_guard
before update or delete on public.feedback_rounds
for each row execute function public.feedback_rounds_guard();

-- Responses are write-once; assignments can only go unsubmitted → submitted.
-- The exceptions are feedback_scramble_round (reinserts rows unchanged) and
-- feedback_rebuild_open_round (only before a round's first response), which
-- set the transaction-local flag feedback.rewriting.
create or replace function public.feedback_responses_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and current_setting('feedback.rewriting', true) = 'on' then
    return old;
  end if;
  raise exception 'Feedback responses cannot be edited or deleted.';
end;
$$;

create trigger feedback_responses_guard
before update or delete on public.feedback_responses
for each row execute function public.feedback_responses_guard();

create or replace function public.feedback_assignments_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('feedback.rewriting', true) = 'on' then
      return old;
    end if;
    raise exception 'Feedback assignments cannot be deleted.';
  end if;
  if new.id <> old.id or new.round_id <> old.round_id or new.reviewer_member_id <> old.reviewer_member_id
     or new.leader_member_id <> old.leader_member_id or (old.submitted and not new.submitted) then
    raise exception 'A feedback assignment can only be marked submitted.';
  end if;
  return new;
end;
$$;

create trigger feedback_assignments_guard
before update or delete on public.feedback_assignments
for each row execute function public.feedback_assignments_guard();

-- A renamed role shows its new title on the open round's forms right away.
-- Closed rounds keep the title the person had then.
create or replace function public.feedback_sync_open_round_titles()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.feedback_round_leaders rl
  set leader_label = new.title
  from public.feedback_rounds fr
  where rl.round_id = fr.id and rl.leader_position = new.key
    and fr.opens_at <= now() and fr.closes_at > now();
  return new;
end;
$$;

create trigger feedback_sync_open_round_titles
after update of title on public.officer_positions
for each row execute function public.feedback_sync_open_round_titles();

-- ---------------------------------------------------------------------------
-- Internal helpers (not callable from the API)
-- ---------------------------------------------------------------------------

-- Midnight Eastern at the start of a date. A window closing "11:59 pm on
-- closes_on" is stored as feedback_et_midnight(closes_on + 1), exclusive.
create or replace function public.feedback_et_midnight(d date)
returns timestamptz
language sql
immutable
as $$
  select (d::timestamp) at time zone 'America/New_York';
$$;

-- The questions asked about a leading position, in order: the shared ones,
-- then that position's own.
create or replace function public.feedback_questions_for(p_position text)
returns text[]
language sql
security definer
set search_path = public
stable
as $$
  select array_agg(q.text order by (q.leader_position is not null), q.sort, q.id)
  from public.feedback_questions q
  where q.leader_position is null or q.leader_position = p_position;
$$;

-- Snapshots leaders, questions and reviewer assignments for every round whose
-- window has started but hasn't been materialized yet. Run by pg_cron every
-- few minutes and lazily by the page, so a round is usable from its first
-- minute. A leader is included when someone is set to review their position.
create or replace function public.feedback_open_due_rounds()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.feedback_rounds;
begin
  for r in
    select * from public.feedback_rounds
    where materialized_at is null and opens_at <= now() and closes_at > now()
    for update skip locked
  loop
    insert into public.feedback_round_leaders (round_id, leader_member_id, leader_position, leader_label, questions)
    select distinct on (lm.id) r.id, lm.id, lp.key, lp.title, public.feedback_questions_for(lp.key)
    from public.officer_positions lp
    join public.members lm on lm.position_key = lp.key
    where lp.leads
      and exists (select 1 from public.feedback_review_pairs p where p.leader_position = lp.key)
      and coalesce(array_length(public.feedback_questions_for(lp.key), 1), 0) > 0
    order by lm.id, lp.sort;

    insert into public.feedback_assignments (round_id, reviewer_member_id, leader_member_id)
    select distinct r.id, rm.id, rl.leader_member_id
    from public.feedback_review_pairs p
    join public.officer_positions rp on rp.key = p.reviewer_position
    join public.officer_positions lp on lp.key = p.leader_position
    join public.members rm on rm.position_key = rp.key
    join public.members lm on lm.position_key = lp.key
    join public.feedback_round_leaders rl on rl.round_id = r.id and rl.leader_member_id = lm.id
    where rm.id <> lm.id;

    update public.feedback_rounds set materialized_at = now() where id = r.id;
  end loop;
end;
$$;

-- Re-snapshots the open round from the current positions and configuration,
-- but only while it has no responses. Returns whether it did.
create or replace function public.feedback_rebuild_open_round()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.feedback_rounds;
begin
  select * into r from public.feedback_rounds
  where opens_at <= now() and closes_at > now()
  for update;
  if not found or exists (select 1 from public.feedback_responses where round_id = r.id) then
    return false;
  end if;

  perform set_config('feedback.rewriting', 'on', true);
  delete from public.feedback_assignments where round_id = r.id;
  delete from public.feedback_round_leaders where round_id = r.id;
  perform set_config('feedback.rewriting', 'off', true);

  update public.feedback_rounds set materialized_at = null where id = r.id;
  perform public.feedback_open_due_rounds();
  return true;
end;
$$;

-- Deletes and reinserts a round's responses and assignments, unchanged, in
-- random order. Afterwards they all carry this transaction's xmin, and
-- their physical order no longer follows submission order.
create or replace function public.feedback_scramble_round(p_round_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  resp public.feedback_responses[];
  asg public.feedback_assignments[];
begin
  perform set_config('feedback.rewriting', 'on', true);

  select array_agg(x order by random()) into resp from public.feedback_responses x where x.round_id = p_round_id;
  select array_agg(x order by random()) into asg from public.feedback_assignments x where x.round_id = p_round_id;

  delete from public.feedback_responses where round_id = p_round_id;
  delete from public.feedback_assignments where round_id = p_round_id;

  insert into public.feedback_assignments select * from unnest(asg);
  insert into public.feedback_responses select * from unnest(resp);

  perform set_config('feedback.rewriting', 'off', true);
end;
$$;

create or replace function public.feedback_scramble_closed_rounds()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.feedback_rounds;
begin
  for r in
    select * from public.feedback_rounds
    where closes_at <= now() and scrambled_at is null and materialized_at is not null
    for update skip locked
  loop
    perform public.feedback_scramble_round(r.id);
    update public.feedback_rounds set scrambled_at = now() where id = r.id;
  end loop;
end;
$$;

-- What pg_cron runs every few minutes, independent of the website.
create or replace function public.feedback_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.feedback_open_due_rounds();
  perform public.feedback_scramble_closed_rounds();
end;
$$;

-- ---------------------------------------------------------------------------
-- API: reviewers
-- ---------------------------------------------------------------------------

-- Whether a round is open right now, for any officer — so someone with no
-- one to review (the President) isn't told "No feedback round is open".
create or replace function public.feedback_current_round()
returns table (round_name text, closes_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_officer() then
    return;
  end if;
  perform public.feedback_open_due_rounds();

  return query
  select fr.name, fr.closes_at from public.feedback_rounds fr
  where fr.opens_at <= now() and fr.closes_at > now();
end;
$$;

-- The signed-in reviewer's own assignments in the open round, and nothing
-- about anyone else's.
create or replace function public.my_feedback_assignments()
returns table (
  assignment_id uuid,
  round_name text,
  closes_at timestamptz,
  leader_name text,
  leader_label text,
  questions text[],
  submitted boolean
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.feedback_open_due_rounds();

  return query
  select a.id, fr.name, fr.closes_at, m.first_name || ' ' || m.last_name,
         rl.leader_label, rl.questions, a.submitted
  from public.feedback_assignments a
  join public.feedback_rounds fr on fr.id = a.round_id
  join public.feedback_round_leaders rl on rl.round_id = a.round_id and rl.leader_member_id = a.leader_member_id
  join public.members m on m.id = a.leader_member_id
  where a.reviewer_member_id = public.current_member_id()
    and fr.opens_at <= now() and fr.closes_at > now()
  order by m.first_name;
end;
$$;

-- The only way a response gets written. Locks the round and the caller's
-- assignment, checks it's theirs, unsubmitted and in an open round, then
-- inserts the anonymous response and marks the assignment submitted in one
-- transaction. Closes the round early once every assignment is submitted.
create or replace function public.submit_leader_feedback(
  p_assignment_id uuid,
  p_ratings smallint[],
  p_keep_doing text,
  p_start_doing text,
  p_change_or_stop text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.feedback_assignments;
  question_count integer;
begin
  -- Submits (and config rebuilds) on the same round take turns, since each
  -- one rewrites all of the round's rows.
  perform 1 from public.feedback_rounds fr
  where fr.id = (select fa.round_id from public.feedback_assignments fa where fa.id = p_assignment_id)
  for update;

  select fa.* into a
  from public.feedback_assignments fa
  join public.feedback_rounds fr on fr.id = fa.round_id
  where fa.id = p_assignment_id
    and fa.reviewer_member_id = public.current_member_id()
    and not fa.submitted
    and fr.opens_at <= now() and fr.closes_at > now()
  for update of fa;

  if not found then
    raise exception 'No open feedback form found for you.' using errcode = 'P0001';
  end if;

  select array_length(rl.questions, 1) into question_count
  from public.feedback_round_leaders rl
  where rl.round_id = a.round_id and rl.leader_member_id = a.leader_member_id;

  -- Checked here, before the insert, because a failed table CHECK puts the
  -- whole row — written answers included — into the error and the Postgres log.
  if p_ratings is null or array_length(p_ratings, 1) is distinct from question_count
     or array_position(p_ratings, null) is not null
     or not (0 <= all (p_ratings) and 5 >= all (p_ratings)) then
    raise exception 'Answer all % ratings with 1-5 or Not sure.', question_count using errcode = 'P0001';
  end if;
  if char_length(p_keep_doing) > 2000 or char_length(p_start_doing) > 2000 or char_length(p_change_or_stop) > 2000 then
    raise exception 'Keep each written answer under 2,000 characters.' using errcode = 'P0001';
  end if;

  insert into public.feedback_responses (round_id, leader_member_id, ratings, keep_doing, start_doing, change_or_stop)
  values (a.round_id, a.leader_member_id, p_ratings,
          nullif(btrim(p_keep_doing), ''), nullif(btrim(p_start_doing), ''), nullif(btrim(p_change_or_stop), ''));

  update public.feedback_assignments set submitted = true where id = a.id;

  if not exists (select 1 from public.feedback_assignments where round_id = a.round_id and not submitted) then
    update public.feedback_rounds set closes_at = now() where id = a.round_id;
  end if;

  perform public.feedback_scramble_round(a.round_id);
  perform public.feedback_scramble_closed_rounds();
end;
$$;

-- ---------------------------------------------------------------------------
-- API: leaders
-- ---------------------------------------------------------------------------

-- Results about the signed-in member only — whatever their position now —
-- for rounds that have closed with at least 3 responses. Each written
-- question is shuffled on its own, so a reviewer's answers aren't shown side
-- by side.
create or replace function public.my_feedback_results()
returns table (
  round_name text,
  closed_at timestamptz,
  leader_label text,
  response_count integer,
  questions text[],
  averages numeric[],
  keep_doing text[],
  start_doing text[],
  change_or_stop text[]
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.feedback_scramble_closed_rounds();

  return query
  select
    fr.name,
    fr.closes_at,
    rl.leader_label,
    count(*)::integer,
    rl.questions,
    array(
      select round(avg(x.ratings[i]) filter (where x.ratings[i] > 0), 1)
      from generate_series(1, array_length(rl.questions, 1)) i
      cross join public.feedback_responses x
      where x.round_id = fr.id and x.leader_member_id = rl.leader_member_id
      group by i order by i
    ),
    array(select x.keep_doing from public.feedback_responses x
          where x.round_id = fr.id and x.leader_member_id = rl.leader_member_id and x.keep_doing is not null
          order by random()),
    array(select x.start_doing from public.feedback_responses x
          where x.round_id = fr.id and x.leader_member_id = rl.leader_member_id and x.start_doing is not null
          order by random()),
    array(select x.change_or_stop from public.feedback_responses x
          where x.round_id = fr.id and x.leader_member_id = rl.leader_member_id and x.change_or_stop is not null
          order by random())
  from public.feedback_round_leaders rl
  join public.feedback_rounds fr on fr.id = rl.round_id
  join public.feedback_responses resp on resp.round_id = rl.round_id and resp.leader_member_id = rl.leader_member_id
  where rl.leader_member_id = public.current_member_id()
    and fr.closes_at <= now()
  group by fr.id, fr.name, fr.closes_at, rl.leader_member_id, rl.leader_label, rl.questions
  having count(*) >= 3
  order by fr.closes_at desc;
end;
$$;

-- For leaders: the open round's overall progress (forms in / forms assigned
-- across everyone), never who has or hasn't submitted.
create or replace function public.feedback_round_progress()
returns table (round_name text, kind text, closes_at timestamptz, submitted integer, assigned integer)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_leader() then
    return;
  end if;
  perform public.feedback_open_due_rounds();

  return query
  select fr.name, fr.kind, fr.closes_at,
         count(*) filter (where a.submitted)::integer, count(a.id)::integer
  from public.feedback_rounds fr
  left join public.feedback_assignments a on a.round_id = fr.id
  where fr.opens_at <= now() and fr.closes_at > now()
  group by fr.id;
end;
$$;

-- For leaders: every leader's form exactly as reviewers see it — the open
-- round's snapshot when that leader is in it, otherwise what the next round
-- would ask. Read-only; nothing here can save a response.
create or replace function public.feedback_form_previews()
returns table (leader_name text, leader_label text, position_name text, questions text[], source text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_leader() then
    return;
  end if;
  perform public.feedback_open_due_rounds();

  return query
  select m.first_name || ' ' || m.last_name, coalesce(rl.leader_label, p.title), public.officer_position_name(p.key),
         coalesce(rl.questions, public.feedback_questions_for(p.key)),
         case when rl.round_id is not null then 'open' else 'next' end
  from public.officer_positions p
  join public.members m on m.position_key = p.key
  left join public.feedback_round_leaders rl
    on rl.leader_member_id = m.id
   and rl.round_id = (select fr.id from public.feedback_rounds fr where fr.opens_at <= now() and fr.closes_at > now())
  where p.leads
    and coalesce(array_length(coalesce(rl.questions, public.feedback_questions_for(p.key)), 1), 0) > 0
  order by p.sort, m.first_name;
end;
$$;

-- Everything the question editor needs, for leaders.
create or replace function public.feedback_config()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  open_round public.feedback_rounds;
begin
  if not public.is_leader() then
    return null;
  end if;
  perform public.feedback_open_due_rounds();
  select * into open_round from public.feedback_rounds where opens_at <= now() and closes_at > now();

  return jsonb_build_object(
    'positions', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'key', p.key, 'title', p.title, 'name', public.officer_position_name(p.key), 'leads', p.leads,
        'holders', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.first_name || ' ' || m.last_name)
                                              order by m.first_name), '[]'::jsonb)
                    from public.members m where m.position_key = p.key)
      ) order by p.sort), '[]'::jsonb)
      from public.officer_positions p
    ),
    'questions', (
      select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'leader_position', q.leader_position, 'text', q.text)
                                order by (q.leader_position is not null), q.leader_position, q.sort, q.id), '[]'::jsonb)
      from public.feedback_questions q
    ),
    'pairs', (
      select coalesce(jsonb_agg(jsonb_build_object('reviewer_position', rp.reviewer_position,
                                                   'leader_position', rp.leader_position)), '[]'::jsonb)
      from public.feedback_review_pairs rp
    ),
    'open_round', case when open_round.id is null then null else jsonb_build_object(
      'name', open_round.name,
      'has_responses', exists (select 1 from public.feedback_responses x where x.round_id = open_round.id)
    ) end,
    'log', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'changed_at', l.changed_at,
        'by', coalesce((select m.first_name || ' ' || m.last_name from public.members m where m.id = l.changed_by), 'Site admin'),
        'what', l.what
      ) order by l.id desc), '[]'::jsonb)
      from (select * from public.leadership_change_log order by id desc limit 100) l
    )
  );
end;
$$;

-- Replaces the questions and review pairs in one go, logs what changed, and
-- applies it to the open round if that round has no responses yet.
-- p_questions: [{id?, leader_position (key or null), text}] in display order.
-- p_pairs: [{reviewer_position, leader_position}].
create or replace function public.save_feedback_config(p_questions jsonb, p_pairs jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  pairs jsonb;
  changes text[];
  bad text;
  had_open boolean;
  applied boolean;
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can edit feedback questions.';
  end if;
  if jsonb_typeof(p_questions) is distinct from 'array' or jsonb_typeof(p_pairs) is distinct from 'array' then
    raise exception 'Questions and pairs must be lists.';
  end if;
  if jsonb_array_length(p_questions) > 40 then
    raise exception 'Use at most 40 questions in total.';
  end if;

  -- Normalize once, so new questions keep the ids generated here.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', coalesce(nullif(e ->> 'id', ''), gen_random_uuid()::text),
           'leader_position', nullif(e ->> 'leader_position', ''),
           'text', btrim(coalesce(e ->> 'text', '')),
           'ord', ord) order by ord), '[]'::jsonb)
  into q
  from jsonb_array_elements(p_questions) with ordinality t (e, ord);

  select coalesce(jsonb_agg(distinct jsonb_build_object('reviewer_position', e ->> 'reviewer_position',
                                                        'leader_position', e ->> 'leader_position')), '[]'::jsonb)
  into pairs
  from jsonb_array_elements(p_pairs) e;

  if exists (select 1 from jsonb_to_recordset(q) x (text text) where char_length(x.text) not between 1 and 200) then
    raise exception 'Each question needs between 1 and 200 characters.';
  end if;
  if (select count(*) from jsonb_to_recordset(q) x (id uuid)) <> (select count(distinct x.id) from jsonb_to_recordset(q) x (id uuid)) then
    raise exception 'A question is listed twice.';
  end if;
  if exists (select 1 from jsonb_to_recordset(q) x (leader_position text)
             where x.leader_position is not null
               and not exists (select 1 from public.officer_positions p where p.key = x.leader_position and p.leads)) then
    raise exception 'Questions can only be about the President or a Vice President.';
  end if;
  if exists (select 1 from jsonb_to_recordset(pairs) x (reviewer_position text, leader_position text)
             where x.reviewer_position = x.leader_position) then
    raise exception 'Nobody can review themselves.';
  end if;
  if exists (select 1 from jsonb_to_recordset(pairs) x (reviewer_position text, leader_position text)
             where not exists (select 1 from public.officer_positions p where p.key = x.reviewer_position)
                or not exists (select 1 from public.officer_positions p where p.key = x.leader_position and p.leads)) then
    raise exception 'Only the President and Vice Presidents can be reviewed, and only by an officer position.';
  end if;
  select string_agg(public.officer_position_name(p.key), ', ') into bad
  from public.officer_positions p
  where p.leads
    and exists (select 1 from jsonb_to_recordset(pairs) x (leader_position text) where x.leader_position = p.key)
    and not exists (select 1 from jsonb_to_recordset(q) x (leader_position text)
                    where x.leader_position is null or x.leader_position = p.key);
  if bad is not null then
    raise exception 'Add at least one question for: %.', bad;
  end if;

  -- What changed, in plain words, for the log.
  with
    scope_label as (
      select null::text as key, 'every leader' as label
      union all select p.key, 'only the ' || public.officer_position_name(p.key) from public.officer_positions p where p.leads
    ),
    old_q as (select id, leader_position, text, sort from public.feedback_questions),
    new_q as (select * from jsonb_to_recordset(q) x (id uuid, leader_position text, text text, ord int)),
    kept as (
      select o.leader_position as scope, o.id,
             row_number() over (partition by o.leader_position order by o.sort, o.id) as old_pos,
             row_number() over (partition by o.leader_position order by n.ord) as new_pos
      from old_q o join new_q n on n.id = o.id and n.leader_position is not distinct from o.leader_position
    ),
    lines as (
      select 1 as k, format('Added question "%s" — %s', n.text, s.label) as line
      from new_q n join scope_label s on s.key is not distinct from n.leader_position
      where not exists (select 1 from old_q o where o.id = n.id)
      union all
      select 2, format('Removed question "%s" — %s', o.text, s.label)
      from old_q o join scope_label s on s.key is not distinct from o.leader_position
      where not exists (select 1 from new_q n where n.id = o.id)
      union all
      select 3, format('Reworded "%s" to "%s"', o.text, n.text)
      from old_q o join new_q n on n.id = o.id
      where n.text <> o.text
      union all
      select 4, format('Moved "%s" from %s to %s', n.text, so.label, sn.label)
      from old_q o join new_q n on n.id = o.id
      join scope_label so on so.key is not distinct from o.leader_position
      join scope_label sn on sn.key is not distinct from n.leader_position
      where n.leader_position is distinct from o.leader_position
      union all
      select 5, format('Reordered questions — %s', s.label)
      from (select distinct scope from kept where old_pos <> new_pos) r
      join scope_label s on s.key is not distinct from r.scope
      union all
      select 6, format('%s now reviews %s', public.officer_position_name(rp.key), public.officer_position_name(lp.key))
      from jsonb_to_recordset(pairs) x (reviewer_position text, leader_position text)
      join public.officer_positions rp on rp.key = x.reviewer_position
      join public.officer_positions lp on lp.key = x.leader_position
      where not exists (select 1 from public.feedback_review_pairs o
                        where o.reviewer_position = x.reviewer_position and o.leader_position = x.leader_position)
      union all
      select 7, format('%s no longer reviews %s', public.officer_position_name(rp.key), public.officer_position_name(lp.key))
      from public.feedback_review_pairs o
      join public.officer_positions rp on rp.key = o.reviewer_position
      join public.officer_positions lp on lp.key = o.leader_position
      where not exists (select 1 from jsonb_to_recordset(pairs) x (reviewer_position text, leader_position text)
                        where x.reviewer_position = o.reviewer_position and x.leader_position = o.leader_position)
    )
  select coalesce(array_agg(line order by k, line), '{}') into changes from lines;

  if cardinality(changes) = 0 then
    return jsonb_build_object('changed', false, 'applied_to_open_round', false);
  end if;

  delete from public.feedback_questions where id not in (select x.id from jsonb_to_recordset(q) x (id uuid));
  insert into public.feedback_questions (id, leader_position, text, sort)
  select x.id, x.leader_position, x.text, (row_number() over (partition by x.leader_position order by x.ord))::smallint
  from jsonb_to_recordset(q) x (id uuid, leader_position text, text text, ord int)
  on conflict (id) do update
    set leader_position = excluded.leader_position, text = excluded.text, sort = excluded.sort;

  -- Supabase rejects a DELETE without WHERE (pg-safeupdate), even in a function.
  delete from public.feedback_review_pairs where true;
  insert into public.feedback_review_pairs (reviewer_position, leader_position)
  select x.reviewer_position, x.leader_position
  from jsonb_to_recordset(pairs) x (reviewer_position text, leader_position text);

  had_open := exists (select 1 from public.feedback_rounds where opens_at <= now() and closes_at > now());
  applied := public.feedback_rebuild_open_round();
  if applied then
    changes := changes || 'Applied to the open round, which had no responses yet.'::text;
  elsif had_open then
    changes := changes || 'Applies from the next round; the open round already has responses.'::text;
  end if;

  insert into public.leadership_change_log (changed_by, what)
  select public.current_member_id(), line from unnest(changes) with ordinality u (line, n) order by n;

  return jsonb_build_object('changed', true, 'applied_to_open_round', applied);
end;
$$;

-- Opens an extra round now, closing at 11:59 pm Eastern on its 14th day
-- (the opening day is day 1). Refused if a round is already open
-- (exclusion constraint) or if it would still be open when the next
-- scheduled round starts.
create or replace function public.open_extra_feedback_round()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  next_scheduled timestamptz;
  closes timestamptz := public.feedback_et_midnight((now() at time zone 'America/New_York')::date + 14);
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can open a feedback round.';
  end if;

  select min(opens_at) into next_scheduled
  from public.feedback_rounds where kind = 'scheduled' and opens_at > now();
  if next_scheduled is not null and next_scheduled < closes then
    raise exception 'A scheduled round starts %, before this one would close.',
      to_char(next_scheduled at time zone 'America/New_York', 'Mon DD');
  end if;

  begin
    insert into public.feedback_rounds (name, kind, opens_at, closes_at)
    values ('Extra round · ' || to_char(now() at time zone 'America/New_York', 'Mon DD, YYYY'),
            'extra', now(), closes)
    returning id into new_id;
  exception when exclusion_violation then
    raise exception 'A feedback round is already open.';
  end;

  perform public.feedback_open_due_rounds();
  return new_id;
end;
$$;

-- The yearly schedule for the current and next school year, for leaders.
create or replace function public.feedback_schedule()
returns table (
  school_year_start smallint,
  term text,
  opens_on date,
  break_starts_on date,
  closes_on date,
  confirmed boolean,
  round_opened boolean
)
language sql
security definer
set search_path = public
stable
as $$
  select w.school_year_start, w.term, w.opens_on, w.break_starts_on, w.closes_on,
         c.school_year_start is not null,
         coalesce(fr.opens_at <= now(), false)
  from public.feedback_windows w
  left join public.feedback_year_confirmations c on c.school_year_start = w.school_year_start
  left join public.feedback_rounds fr on fr.school_year_start = w.school_year_start and fr.term = w.term
  where public.is_leader()
    and w.school_year_start >= extract(year from (now() at time zone 'America/New_York') - interval '7 months')
  order by w.school_year_start, array_position(array['fall', 'christmas', 'spring'], w.term);
$$;

-- Saves (unconfirmed) the three windows for a school year. Windows whose
-- round has already opened are left alone. Saving un-confirms the year and
-- drops its not-yet-opened scheduled rounds until it's confirmed again.
create or replace function public.save_feedback_schedule(p_school_year_start integer, p_windows jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  w jsonb;
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can edit the feedback schedule.';
  end if;

  for w in select * from jsonb_array_elements(p_windows) loop
    if exists (select 1 from public.feedback_rounds
               where school_year_start = p_school_year_start and term = w ->> 'term' and opens_at <= now()) then
      continue;
    end if;
    if (w ->> 'opens_on')::date <= (now() at time zone 'America/New_York')::date then
      raise exception 'The % window must open after today.', w ->> 'term';
    end if;
    if (w ->> 'opens_on')::date > (w ->> 'break_starts_on')::date - 14 then
      raise exception 'The % round must open at least two weeks before the break starts.', w ->> 'term';
    end if;
    if (w ->> 'break_starts_on')::date > (w ->> 'closes_on')::date then
      raise exception 'The % break must end on or after the day it starts.', w ->> 'term';
    end if;
    insert into public.feedback_windows (school_year_start, term, opens_on, break_starts_on, closes_on)
    values (p_school_year_start, w ->> 'term', (w ->> 'opens_on')::date,
            (w ->> 'break_starts_on')::date, (w ->> 'closes_on')::date)
    on conflict (school_year_start, term) do update
      set opens_on = excluded.opens_on, break_starts_on = excluded.break_starts_on, closes_on = excluded.closes_on;
  end loop;

  if exists (
    select 1 from public.feedback_windows a join public.feedback_windows b
      on a.school_year_start = b.school_year_start and a.term <> b.term
    where a.school_year_start = p_school_year_start
      and daterange(a.opens_on, a.closes_on, '[]') && daterange(b.opens_on, b.closes_on, '[]')
  ) then
    raise exception 'Feedback windows in the same year cannot overlap.';
  end if;

  delete from public.feedback_rounds
  where school_year_start = p_school_year_start and kind = 'scheduled' and opens_at > now();
  delete from public.feedback_year_confirmations where school_year_start = p_school_year_start;
end;
$$;

-- Confirms a saved year: creates its scheduled rounds. A scheduled round
-- only exists — and so only ever opens — once its year is confirmed.
create or replace function public.confirm_feedback_schedule(p_school_year_start integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can confirm the feedback schedule.';
  end if;
  if (select count(*) from public.feedback_windows where school_year_start = p_school_year_start) <> 3 then
    raise exception 'Enter all three windows before confirming.';
  end if;
  -- Saved dates can go stale before anyone confirms them; a round must not
  -- spring open in the past.
  if exists (
    select 1 from public.feedback_windows w
    where w.school_year_start = p_school_year_start
      and w.opens_on <= (now() at time zone 'America/New_York')::date
      and not exists (select 1 from public.feedback_rounds fr
                      where fr.school_year_start = w.school_year_start and fr.term = w.term)
  ) then
    raise exception 'A window''s opening date has already passed. Update the dates, save, then confirm.';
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
      and not exists (select 1 from public.feedback_rounds fr
                      where fr.school_year_start = w.school_year_start and fr.term = w.term);
  exception when exclusion_violation then
    raise exception 'One of these windows overlaps a round that is already scheduled or open.';
  end;

  insert into public.feedback_year_confirmations (school_year_start, confirmed_by)
  values (p_school_year_start, public.current_member_id())
  on conflict (school_year_start) do nothing;
end;
$$;

-- ---------------------------------------------------------------------------
-- Service role only: the mailer (not scheduled; see the README).
-- ---------------------------------------------------------------------------

-- Email batches that are due and not yet sent. One row per recipient.
create or replace function public.feedback_emails_due()
returns table (batch_key text, kind text, email text, first_name text, round_name text, closes_at timestamptz,
               school_year_start smallint)
language plpgsql
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone 'America/New_York')::date;
  next_year smallint := extract(year from today)::smallint;
begin
  perform public.feedback_tick();

  -- Round opened: every assigned reviewer.
  return query
  select 'round:' || fr.id || ':opened', 'opened', m.email, m.first_name, fr.name, fr.closes_at, null::smallint
  from public.feedback_rounds fr
  join (select distinct fa.round_id, fa.reviewer_member_id from public.feedback_assignments fa) a on a.round_id = fr.id
  join public.members m on m.id = a.reviewer_member_id
  where fr.materialized_at is not null and fr.opens_at <= now() and fr.closes_at > now()
    and not exists (select 1 from public.feedback_email_log l where l.key = 'round:' || fr.id || ':opened');

  -- 3 days before close: reviewers with anything unsubmitted.
  return query
  select 'round:' || fr.id || ':reminder', 'reminder', m.email, m.first_name, fr.name, fr.closes_at, null::smallint
  from public.feedback_rounds fr
  join (select distinct fa.round_id, fa.reviewer_member_id from public.feedback_assignments fa where not fa.submitted) a
    on a.round_id = fr.id
  join public.members m on m.id = a.reviewer_member_id
  where fr.closes_at > now() and fr.closes_at <= now() + interval '3 days'
    and fr.opens_at <= now() - interval '1 day'
    and not exists (select 1 from public.feedback_email_log l where l.key = 'round:' || fr.id || ':reminder');

  -- From August 1, weekly until the coming school year is confirmed.
  return query
  select 'schedule:' || next_year || ':' || today, 'schedule', m.email, m.first_name, null::text,
         null::timestamptz, next_year
  from public.members m
  join public.officer_positions p on p.key = m.position_key and p.leads
  where today >= make_date(next_year, 8, 1)
    and not exists (select 1 from public.feedback_year_confirmations c where c.school_year_start = next_year)
    and not exists (select 1 from public.feedback_email_log l
                    where l.key like 'schedule:' || next_year || ':%' and l.sent_at > now() - interval '7 days');
end;
$$;

create or replace function public.feedback_mark_email_sent(p_batch_key text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.feedback_email_log (key) values (p_batch_key) on conflict do nothing;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Supabase grants EXECUTE to public by default, so revoke first.
-- ---------------------------------------------------------------------------
revoke execute on function
  public.feedback_sync_open_round_titles(),
  public.feedback_rounds_guard(), public.feedback_responses_guard(), public.feedback_assignments_guard(),
  public.feedback_et_midnight(date), public.feedback_questions_for(text), public.feedback_open_due_rounds(),
  public.feedback_rebuild_open_round(), public.feedback_scramble_round(uuid), public.feedback_scramble_closed_rounds(),
  public.feedback_tick(), public.feedback_current_round(), public.my_feedback_assignments(),
  public.submit_leader_feedback(uuid, smallint[], text, text, text), public.my_feedback_results(),
  public.feedback_round_progress(), public.feedback_form_previews(), public.feedback_config(),
  public.save_feedback_config(jsonb, jsonb), public.open_extra_feedback_round(), public.feedback_schedule(),
  public.save_feedback_schedule(integer, jsonb), public.confirm_feedback_schedule(integer),
  public.feedback_emails_due(), public.feedback_mark_email_sent(text)
from public, anon, authenticated;

grant execute on function
  public.feedback_current_round(), public.my_feedback_assignments(),
  public.submit_leader_feedback(uuid, smallint[], text, text, text), public.my_feedback_results(),
  public.feedback_round_progress(), public.feedback_form_previews(), public.feedback_config(),
  public.save_feedback_config(jsonb, jsonb), public.open_extra_feedback_round(), public.feedback_schedule(),
  public.save_feedback_schedule(integer, jsonb), public.confirm_feedback_schedule(integer)
to authenticated;

grant execute on function
  public.feedback_tick(), public.feedback_emails_due(), public.feedback_mark_email_sent(text)
to service_role;

-- ---------------------------------------------------------------------------
-- Starting configuration (2026–27). The President and VPs can change it on
-- the Leadership feedback page.
-- ---------------------------------------------------------------------------
insert into public.feedback_questions (leader_position, text, sort) values
  (null, 'Communicates clearly and early enough to act on', 1),
  (null, 'Follows through on what they commit to', 2),
  (null, 'Gives officers the support they need to do their roles', 3),
  (null, 'Listens to ideas and disagreement', 4),
  (null, 'Comes prepared and uses meeting time well', 5),
  (null, 'Gives officers real ownership without leaving them on their own', 6),
  ('president', 'Sets a clear direction and priorities for the club', 1),
  ('president', 'Makes timely decisions and keeps both VP areas connected', 2),
  ('vp_events_development', 'Plans events and development trips with enough lead time', 1),
  ('vp_events_development', 'Keeps Internal Affairs roles and tasks clear', 2),
  ('vp_treasurer_marketing', 'Reviews work and gives useful feedback quickly', 1),
  ('vp_treasurer_marketing', 'Keeps fundraising and marketing goals clear', 2);

insert into public.feedback_review_pairs (reviewer_position, leader_position) values
  ('events', 'vp_events_development'), ('events', 'president'),
  ('development', 'vp_events_development'), ('development', 'president'),
  ('treasurer', 'vp_treasurer_marketing'), ('treasurer', 'president'),
  ('marketing', 'vp_treasurer_marketing'), ('marketing', 'president'),
  ('secretary', 'vp_events_development'), ('secretary', 'vp_treasurer_marketing'), ('secretary', 'president'),
  ('vp_events_development', 'president'),
  ('vp_treasurer_marketing', 'president');

-- Spring 2027 is the one remaining window this school year; later years are
-- entered by the President/VPs on the Leadership feedback page.
insert into public.feedback_windows (school_year_start, term, opens_on, break_starts_on, closes_on)
values (2026, 'spring', '2027-02-26', '2027-03-12', '2027-03-21');

insert into public.feedback_rounds (name, kind, school_year_start, term, opens_at, closes_at)
values ('Spring 2027', 'scheduled', 2026, 'spring',
        public.feedback_et_midnight('2027-02-26'), public.feedback_et_midnight('2027-03-22'));

insert into public.feedback_year_confirmations (school_year_start) values (2026);

commit;
