-- Spec 001 T7: list_members.
--
-- Clients can read `memberships` (user ids and roles) but not `auth.users`, so they cannot show who
-- a member is. This function joins the two for one organization. It is SECURITY DEFINER because of
-- that join, so it checks membership itself.
--
-- Decision: every member of an organization can see its roster with emails. That is normal for a
-- workspace app, and `memberships` already shows every member's user id and role to every member.
-- Non-members (and callers asking about an organization that does not exist) get `forbidden`.

create function public.list_members(org uuid)
returns table (
  member_id uuid,
  member_email text,
  member_role public.org_role,
  joined_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if not public.is_org_member(org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  return query
    select m.user_id, u.email::text, m.role, m.created_at
    from public.memberships m
    join auth.users u on u.id = m.user_id
    where m.org_id = org
    order by
      case m.role when 'owner' then 0 when 'admin' then 1 when 'approver' then 2 else 3 end,
      lower(u.email::text);
end;
$$;

revoke all on function public.list_members(uuid) from public, anon;
grant execute on function public.list_members(uuid) to authenticated;

comment on function public.list_members(uuid) is
  'Roster of an organization with emails, for its members only.';
