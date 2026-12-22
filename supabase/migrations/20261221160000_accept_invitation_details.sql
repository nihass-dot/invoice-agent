-- Spec 001 T6: give accept_invitation's two recoverable errors a DETAIL the app can show.
--
--   invitation_email_mismatch  detail = the domain of the invited address ("example.com"), never the
--                              full address (spec 001 edge case).
--   already_member             detail = the organization's slug, so the app can redirect the person
--                              into the organization they already belong to.
--
-- The error codes (messages), the order of the checks and the grants are unchanged; `create or
-- replace` keeps the existing grants. Nothing is revealed before the token's hash matches an
-- invitation, and an unknown token still returns no detail.

create or replace function public.accept_invitation(invitation_token text)
returns public.memberships
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  user_email text;
  inv public.invitations;
  member public.memberships;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select lower(u.email) into user_email
  from auth.users u
  where u.id = uid and u.email_confirmed_at is not null;

  select * into inv
  from public.invitations i
  where i.token_hash = encode(sha256(convert_to(coalesce(invitation_token, ''), 'UTF8')), 'hex')
  for update;

  if not found then
    raise exception 'invitation_not_found';
  end if;

  -- Check identity first so a stranger holding a link learns nothing about its state.
  if user_email is null or user_email <> inv.email then
    -- The detail names only the domain of the invited address (spec 001: never the full address).
    raise exception 'invitation_email_mismatch' using detail = split_part(inv.email, '@', 2);
  end if;
  if inv.accepted_at is not null then
    raise exception 'invitation_used';
  end if;
  if inv.revoked_at is not null then
    raise exception 'invitation_revoked';
  end if;
  if inv.expires_at <= now() then
    raise exception 'invitation_expired';
  end if;
  if exists (
    select 1 from public.memberships m where m.org_id = inv.org_id and m.user_id = uid
  ) then
    -- The detail is the organization's slug, so the app can send an existing member into it. This
    -- is only reached by someone who is already a member, so it tells them nothing new.
    raise exception 'already_member'
      using detail = (select o.slug from public.organizations o where o.id = inv.org_id);
  end if;

  insert into public.memberships (org_id, user_id, role)
  values (inv.org_id, uid, inv.role)
  returning * into member;

  update public.invitations
  set accepted_at = now(), accepted_by = uid
  where id = inv.id;

  return member;
end;
$$;
