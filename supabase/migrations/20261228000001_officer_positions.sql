-- Officer positions: the fixed list behind members.officer_role (the
-- "Officer role" column in /admin → Roster). Leadership feedback uses these
-- same positions and holders. Only the President and VPs can change who
-- holds a position, and every change is logged.
--
-- Runs as one transaction: if any current officer_role doesn't match a
-- position, it stops and changes nothing.

begin;

create table public.officer_positions (
  key text primary key,
  label text not null unique,
  -- The President and VPs: they change positions, run leadership feedback,
  -- and are the leaders reviewed.
  leads boolean not null default false,
  sort smallint not null default 0
);

insert into public.officer_positions (key, label, leads, sort) values
  ('president', 'President', true, 1),
  ('vp_internal', 'VP of Internal Affairs', true, 2),
  ('vp_external', 'VP of External Affairs', true, 3),
  ('secretary', 'Secretary', false, 4),
  ('social', 'Social head', false, 5),
  ('legacy', 'Legacy head', false, 6),
  ('finance', 'Finance head', false, 7),
  ('marketing', 'Marketing head', false, 8);

-- The 2026–27 officers, by email, so their roles match a position exactly.
update public.members m
set officer_role = v.label
from (values
  ('aibeejavettew@southern.edu', 'President'),
  ('cabezascody@southern.edu', 'VP of Internal Affairs'),
  ('acornelius@southern.edu', 'VP of External Affairs'),
  ('isabellaf@southern.edu', 'Secretary'),
  ('blatour@southern.edu', 'Social head'),
  ('stevemota@southern.edu', 'Legacy head'),
  ('sarahchobotar@southern.edu', 'Finance head'),
  ('nathanprofir@southern.edu', 'Marketing head')
) v (email, label)
where lower(m.email) = v.email;

do $$
declare
  unknown text;
begin
  select string_agg(format('%s (%s)', officer_role, email), ', ' order by officer_role) into unknown
  from public.members
  where officer_role is not null and officer_role not in (select label from public.officer_positions);
  if unknown is not null then
    raise exception 'These officer roles don''t match a position: %. Nothing was changed.', unknown;
  end if;
end;
$$;

alter table public.members
  add constraint members_officer_role_position_fkey
  foreign key (officer_role) references public.officer_positions (label) on update cascade;

-- Anyone signed in can read the list (the Roster dropdown); nobody can edit
-- it through the API. The site admin edits it in the Table Editor.
alter table public.officer_positions enable row level security;
revoke all on public.officer_positions from anon, authenticated;
grant select on public.officer_positions to authenticated;
create policy officer_positions_select on public.officer_positions for select to authenticated using (true);

-- Who changed positions, feedback questions or review pairs, and when.
-- Shown to the President and VPs on the Leadership feedback page.
create table public.leadership_change_log (
  id bigint generated always as identity primary key,
  changed_at timestamptz not null default now(),
  changed_by uuid references public.members (id) on delete set null, -- null: the site admin, in Supabase
  what text not null
);
alter table public.leadership_change_log enable row level security;
revoke all on public.leadership_change_log from anon, authenticated;

-- True if the signed-in user holds a leading position (President or a VP).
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
    join public.officer_positions p on p.label = m.officer_role
    where m.user_id = auth.uid() and p.leads
  );
$$;

-- Only the President and VPs can give, change or remove a position through
-- the API (/admin → Roster). The SQL Editor and service role are exempt.
-- Every change is logged.
create or replace function public.members_guard_position()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.officer_role is not distinct from old.officer_role then
    return new;
  end if;
  if tg_op = 'INSERT' and new.officer_role is null then
    return new;
  end if;

  if coalesce(auth.jwt() ->> 'role', '') in ('authenticated', 'anon') and not public.is_leader() then
    raise exception 'Only the President and VPs can change officer positions.';
  end if;

  insert into public.leadership_change_log (changed_by, what)
  values (
    public.current_member_id(),
    case
      when new.officer_role is null then format('Removed %s %s as %s', new.first_name, new.last_name, old.officer_role)
      when tg_op = 'INSERT' or old.officer_role is null then format('Made %s %s %s', new.first_name, new.last_name, new.officer_role)
      else format('Moved %s %s from %s to %s', new.first_name, new.last_name, old.officer_role, new.officer_role)
    end
  );
  return new;
end;
$$;

create trigger members_guard_position
before insert or update on public.members
for each row execute function public.members_guard_position();

revoke execute on function public.is_leader(), public.members_guard_position() from public, anon, authenticated;
grant execute on function public.is_leader() to authenticated;

commit;
