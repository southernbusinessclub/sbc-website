-- Stops officers from taking over another member's login.
--
-- members_update_officer (and members_insert_officer) let any officer write
-- any column of any member row through the API. That included user_id — the
-- link between a roster record and a login — so an officer could point
-- someone else's record at their own login (or theirs at someone else's)
-- and from then on be that person to every RLS policy and function keyed on
-- auth.uid() / current_member_id().
--
-- For signed-in API callers this trigger now blocks:
--   - changing a row's id;
--   - changing user_id, except claiming an unclaimed row as yourself with a
--     matching verified email (what claim_roster does);
--   - inserting a row linked to a login whose email doesn't match the row's
--     (approve_join_request still works: it copies the requester's own email);
--   - changing the email of a claimed row or an officer's row.
-- The service role and the SQL Editor are unaffected, and every other
-- roster edit in /admin (officer role, dues, notes, …) works as before.

create or replace function public.members_guard_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.user_id is not null
       and not exists (select 1 from auth.users u where u.id = new.user_id and lower(u.email) = lower(new.email)) then
      raise exception 'A member record can only be linked to the login with the same email.';
    end if;
    return new;
  end if;

  if new.id <> old.id then
    raise exception 'A member record''s id cannot be changed.';
  end if;

  if new.user_id is distinct from old.user_id
     and not (old.user_id is null
              and new.user_id = auth.uid()
              and lower(new.email) = lower(coalesce(auth.jwt() ->> 'email', ''))) then
    raise exception 'Only the member themself can link a login to their record, by claiming it.';
  end if;

  if lower(new.email) <> lower(old.email) and (old.user_id is not null or old.officer_role is not null) then
    raise exception 'This member''s email can only be changed by the site admin.';
  end if;

  return new;
end;
$$;

revoke execute on function public.members_guard_identity() from public, anon, authenticated;

create trigger members_guard_identity
before insert or update on public.members
for each row execute function public.members_guard_identity();
