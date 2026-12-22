-- Spec 001 T5: create_invitation.
--
-- The app generates a random token and sends only its sha256 hex here. This function does, in one
-- transaction, everything that must not be split across client calls:
--   1. checks the caller may invite (owner or admin; only an owner may invite an owner),
--   2. refuses an email that already belongs to a member of the organization,
--   3. revokes any earlier unaccepted invitation for the same organization and email, expired
--      ones included (the partial unique index counts an expired, unrevoked row as pending);
--      only an owner may replace a pending owner invitation, as with revoking under RLS,
--   4. inserts the new invitation (the database sets the 7-day expiry and `invited_by`).
-- It is SECURITY DEFINER because step 2 needs the member's email from auth.users, which clients
-- cannot read. It returns no token hash.
--
-- Error codes (message): not_authenticated, forbidden, invalid_email, invalid_token_hash,
-- already_member. A caller who is not an owner or admin always gets `forbidden`, whether or not the
-- organization exists, so the call cannot be used to probe for organizations.

create function public.create_invitation(
  org uuid,
  invite_email text,
  invite_role public.org_role,
  hash text
)
returns table (
  inv_id uuid,
  inv_email text,
  inv_role public.org_role,
  inv_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  clean_email text := lower(btrim(invite_email));
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if not public.has_org_role(org, array['owner', 'admin']::public.org_role[])
     or (invite_role = 'owner' and public.org_role_of(org) is distinct from 'owner') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if clean_email is null
     or char_length(clean_email) > 254
     or clean_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid_email';
  end if;

  if hash is null or hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_token_hash';
  end if;

  if exists (
    select 1
    from public.memberships m
    join auth.users u on u.id = m.user_id
    where m.org_id = org and lower(u.email) = clean_email
  ) then
    raise exception 'already_member';
  end if;

  -- This function bypasses RLS (security definer), so apply the revoke rule here: only an owner may
  -- touch a pending owner invitation. Without this an admin could replace one with a lower role.
  if public.org_role_of(org) is distinct from 'owner' and exists (
    select 1
    from public.invitations i
    where i.org_id = org
      and i.email = clean_email
      and i.role = 'owner'
      and i.accepted_at is null
      and i.revoked_at is null
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  update public.invitations i
     set revoked_at = now()
   where i.org_id = org
     and i.email = clean_email
     and i.accepted_at is null
     and i.revoked_at is null;

  return query
    insert into public.invitations as i (org_id, email, role, token_hash, invited_by)
    values (org, clean_email, invite_role, hash, uid)
    returning i.id, i.email, i.role, i.expires_at;
end;
$$;

revoke all on function public.create_invitation(uuid, text, public.org_role, text) from public, anon;
grant execute on function public.create_invitation(uuid, text, public.org_role, text) to authenticated;

comment on function public.create_invitation(uuid, text, public.org_role, text) is
  'Atomic invite: role check, already-member check, replace pending, insert. Takes the token hash, never the token.';
