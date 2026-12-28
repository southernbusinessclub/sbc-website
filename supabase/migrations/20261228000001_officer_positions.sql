-- Officer roles, managed by the President and Vice Presidents in /admin.
--
-- A role is a row with a stable key; its title is just a label that can be
-- renamed. Everything else — who holds it (members.position_key), who
-- reviews whom and what they're asked in leadership feedback, and leader
-- access — points at the key, so renaming a role never breaks any of it.
-- Titles can repeat: the two Vice Presidents are both "Vice President" and
-- are told apart by the roles that report to them.
--
-- members.officer_role stays the plain title (what the rest of the site
-- already shows); a trigger keeps it equal to the role's current title.
--
-- Runs as one transaction: if a current officer's title or record doesn't
-- match what's expected below, it stops and changes nothing.

begin;

create table public.officer_positions (
  key text primary key default gen_random_uuid()::text,
  title text not null check (char_length(btrim(title)) between 1 and 60),
  -- The role this one reports to; a Vice President "oversees" the roles
  -- that report to it.
  reports_to text references public.officer_positions (key) on update cascade on delete set null,
  -- Leader roles (President, Vice Presidents) manage roles and leadership
  -- feedback, and are the leaders reviewed.
  leads boolean not null default false,
  sort smallint not null default 100,
  check (reports_to is distinct from key)
);

insert into public.officer_positions (key, title, reports_to, leads, sort) values
  ('president', 'President', null, true, 1),
  ('vp_events_development', 'Vice President', null, true, 2),
  ('vp_treasurer_marketing', 'Vice President', null, true, 3),
  ('secretary', 'Secretary', null, false, 4),
  ('events', 'Events Coordinator', 'vp_events_development', false, 5),
  ('development', 'Development Coordinator', 'vp_events_development', false, 6),
  ('treasurer', 'Treasurer', 'vp_treasurer_marketing', false, 7),
  ('marketing', 'Marketing Director', 'vp_treasurer_marketing', false, 8);

-- A role's full name where two could share a title:
-- "Vice President (oversees Events Coordinator and Development Coordinator)".
create or replace function public.officer_position_name(p_key text)
returns text
language sql
security definer
set search_path = public
stable
as $$
  select p.title || coalesce(' (oversees ' || (
           select case
                    when count(*) <= 2 then string_agg(c.title, ' and ' order by c.sort, c.title)
                    else array_to_string((array_agg(c.title order by c.sort, c.title))[1:count(*) - 1], ', ')
                         || ' and ' || (array_agg(c.title order by c.sort, c.title))[count(*)]
                  end
           from public.officer_positions c
           where c.reports_to = p.key
         ) || ')', '')
  from public.officer_positions p
  where p.key = p_key;
$$;

alter table public.members
  add column position_key text references public.officer_positions (key) on update cascade;

-- The 2026–27 officers, matched by email ignoring capital letters. Titles are
-- kept exactly as they are; any mismatch stops the migration.
do $$
declare
  problem text;
begin
  create temp table current_officers (email text, position_key text) on commit drop;
  insert into current_officers values
    ('aibeejavettew@southern.edu', 'president'),
    ('cabezascody@southern.edu', 'vp_events_development'),
    ('acornelius@southern.edu', 'vp_treasurer_marketing'),
    ('isabellaf@southern.edu', 'secretary'),
    ('blatour@southern.edu', 'events'),
    ('stevemota@southern.edu', 'development'),
    ('sarahchobotar@southern.edu', 'treasurer'),
    ('nathanprofir@southern.edu', 'marketing');

  -- A brand-new project (none of them on the roster) just starts with no
  -- officers; anything in between is a mistake worth stopping for.
  select string_agg(c.email, ', ') into problem
  from current_officers c
  where not exists (select 1 from public.members m where lower(m.email) = lower(c.email));
  if problem is not null
     and exists (select 1 from current_officers c join public.members m on lower(m.email) = lower(c.email)) then
    raise exception 'No member record for: %. Nothing was changed.', problem;
  end if;

  select string_agg(format('%s is "%s", expected "%s"', m.email, coalesce(m.officer_role, 'no role'), p.title), '; ')
  into problem
  from current_officers c
  join public.members m on lower(m.email) = lower(c.email)
  join public.officer_positions p on p.key = c.position_key
  where m.officer_role is distinct from p.title;
  if problem is not null then
    raise exception 'Titles don''t match: %. Nothing was changed.', problem;
  end if;

  update public.members m
  set position_key = c.position_key
  from current_officers c
  where lower(m.email) = lower(c.email);

  select string_agg(format('%s (%s)', officer_role, email), ', ' order by officer_role) into problem
  from public.members
  where officer_role is not null and position_key is null;
  if problem is not null then
    raise exception 'These members have an officer role but no position: %. Nothing was changed.', problem;
  end if;
end;
$$;

-- Anyone signed in can read the roles (the Roster dropdown); changes go
-- through the functions below.
alter table public.officer_positions enable row level security;
revoke all on public.officer_positions from anon, authenticated;
grant select on public.officer_positions to authenticated;
create policy officer_positions_select on public.officer_positions for select to authenticated using (true);

-- Who changed roles, who holds them, feedback questions or review pairs, and
-- when. Shown to leaders on the Leadership feedback page.
create table public.leadership_change_log (
  id bigint generated always as identity primary key,
  changed_at timestamptz not null default now(),
  changed_by uuid references public.members (id) on delete set null, -- null: the site admin, in Supabase
  what text not null
);
alter table public.leadership_change_log enable row level security;
revoke all on public.leadership_change_log from anon, authenticated;

-- True if the signed-in user holds a leader role.
create or replace function public.is_leader()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.members m
    join public.officer_positions p on p.key = m.position_key
    where m.user_id = auth.uid() and p.leads
  );
$$;

-- Someone must always hold a leader role, or nobody could manage roles from
-- the site again (the SQL Editor could still fix it).
create or replace function public.officer_assert_leader_remains()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.members m join public.officer_positions p on p.key = m.position_key where p.leads
  ) then
    raise exception 'Someone has to keep holding a leader role (President or Vice President).';
  end if;
end;
$$;

-- Keeps officer_role equal to the role's title, lets only leaders change who
-- holds a role through the API (the SQL Editor and service role are exempt),
-- and logs every change. Setting officer_role to null still means "no longer
-- an officer"; typing a title doesn't pick a role, since titles can repeat.
create or replace function public.members_guard_position()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_key text := case when tg_op = 'UPDATE' then old.position_key end;
  old_role text := case when tg_op = 'UPDATE' then old.officer_role end;
begin
  if new.position_key is not distinct from old_key and new.officer_role is distinct from old_role then
    if new.officer_role is null then
      new.position_key := null;
    elsif new.officer_role is distinct from (select p.title from public.officer_positions p where p.key = new.position_key) then
      raise exception 'Choose a role from the list instead of typing a title.';
    end if;
  end if;

  new.officer_role := (select p.title from public.officer_positions p where p.key = new.position_key);

  if new.position_key is not distinct from old_key then
    return new;
  end if;

  if coalesce(auth.jwt() ->> 'role', '') in ('authenticated', 'anon') and not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can change who holds a role.';
  end if;

  insert into public.leadership_change_log (changed_by, what)
  values (
    public.current_member_id(),
    case
      when new.position_key is null then
        format('Removed %s %s as %s', new.first_name, new.last_name, public.officer_position_name(old_key))
      when old_key is null then
        format('Made %s %s %s', new.first_name, new.last_name, public.officer_position_name(new.position_key))
      else
        format('Moved %s %s from %s to %s', new.first_name, new.last_name,
               public.officer_position_name(old_key), public.officer_position_name(new.position_key))
    end
  );
  return new;
end;
$$;

create trigger members_guard_position
before insert or update on public.members
for each row execute function public.members_guard_position();

create or replace function public.members_check_leader_remains()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Only changes made through the site; the SQL Editor and service role can
  -- always rearrange roles (and fix a lockout).
  if coalesce(auth.jwt() ->> 'role', '') in ('authenticated', 'anon') then
    perform public.officer_assert_leader_remains();
  end if;
  return null;
end;
$$;

-- Deferred, so moving the President role from one person to another in two
-- steps (clear, then set) still works inside one transaction.
create constraint trigger members_check_leader_remains
after update of position_key or delete on public.members
deferrable initially deferred
for each row execute function public.members_check_leader_remains();

-- A renamed role shows its new title everywhere at once.
create or replace function public.officer_positions_sync_title()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.members set officer_role = new.title where position_key = new.key and officer_role is distinct from new.title;
  return new;
end;
$$;

create trigger officer_positions_sync_title
after update of title on public.officer_positions
for each row execute function public.officer_positions_sync_title();

-- Adds a role (p_key null) or changes one: title, who it reports to, whether
-- it's a leader role. Leaders only. Returns the role's key.
create or replace function public.save_officer_role(p_key text, p_title text, p_reports_to text, p_leads boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  prev public.officer_positions;
  v_key text;
  v_title text := btrim(coalesce(p_title, ''));
  v_reports text := nullif(p_reports_to, '');
  v_leads boolean;
  v_before text;
  changes text[] := '{}';
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can change roles.';
  end if;
  if char_length(v_title) not between 1 and 60 then
    raise exception 'A role''s title needs between 1 and 60 characters.';
  end if;
  if v_reports is not null and not exists (select 1 from public.officer_positions p where p.key = v_reports) then
    raise exception 'The role it reports to no longer exists.';
  end if;

  if p_key is null then
    insert into public.officer_positions (title, reports_to, leads, sort)
    values (v_title, v_reports, coalesce(p_leads, false),
            coalesce((select max(p.sort) from public.officer_positions p), 0) + 1)
    returning key into v_key;
    changes := array[format('Added the role %s', public.officer_position_name(v_key))];
  else
    select * into prev from public.officer_positions p where p.key = p_key for update;
    if not found then
      raise exception 'That role no longer exists.';
    end if;
    v_key := p_key;
    v_leads := coalesce(p_leads, prev.leads);
    -- A role can't end up reporting to itself, directly or through others.
    if v_reports is not null and exists (
      with recursive up (k) as (
        select v_reports
        union
        select p.reports_to from public.officer_positions p join up on p.key = up.k where p.reports_to is not null
      )
      select 1 from up where up.k = v_key
    ) then
      raise exception 'A role can''t report to itself, even through another role.';
    end if;
    v_before := public.officer_position_name(v_key);
    update public.officer_positions p
    set title = v_title, reports_to = v_reports, leads = v_leads
    where p.key = v_key;
    if prev.title <> v_title then
      changes := changes || format('Renamed %s to %s', v_before, v_title);
    end if;
    if prev.reports_to is distinct from v_reports then
      changes := changes || case
        when v_reports is null then format('%s no longer reports to anyone', v_title)
        else format('%s now reports to %s', v_title, public.officer_position_name(v_reports))
      end;
    end if;
    if prev.leads is distinct from v_leads then
      changes := changes || format(case when v_leads then 'Gave %s leader access' else 'Removed leader access from %s' end,
                                   public.officer_position_name(v_key));
    end if;
  end if;

  perform public.officer_assert_leader_remains();
  insert into public.leadership_change_log (changed_by, what)
  select public.current_member_id(), c from unnest(changes) c;
  return v_key;
end;
$$;

-- Removes a role nobody holds. Its feedback questions and review pairs go
-- with it; past results keep the title the person had.
create or replace function public.delete_officer_role(p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := public.officer_position_name(p_key);
begin
  if not public.is_leader() then
    raise exception 'Only the President and Vice Presidents can change roles.';
  end if;
  if v_name is null then
    raise exception 'That role no longer exists.';
  end if;
  if exists (select 1 from public.members m where m.position_key = p_key) then
    raise exception 'Give everyone in this role a different role (or none) before removing it.';
  end if;
  delete from public.officer_positions p where p.key = p_key;
  insert into public.leadership_change_log (changed_by, what)
  values (public.current_member_id(), format('Removed the role %s', v_name));
end;
$$;

revoke execute on function
  public.is_leader(), public.officer_position_name(text), public.officer_assert_leader_remains(),
  public.members_guard_position(), public.members_check_leader_remains(), public.officer_positions_sync_title(),
  public.save_officer_role(text, text, text, boolean), public.delete_officer_role(text)
from public, anon, authenticated;
grant execute on function
  public.is_leader(), public.save_officer_role(text, text, text, boolean), public.delete_officer_role(text)
to authenticated;

commit;
