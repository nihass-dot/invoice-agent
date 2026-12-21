-- Spec 001 (T2): tenancy foundation.
-- organizations, memberships, invitations + RLS, role helpers, RPCs, last-owner guard.
-- Design: docs/specs/001-org-and-auth/plan.md. Decisions: ADR 0001 (RLS), ADR 0002 (no ORM).
--
-- Security model in one paragraph:
--   * RLS is enabled on every table and nothing is exposed to `anon`.
--   * Authenticated users get only the table/column privileges they need; creating an
--     organization and accepting an invitation happen through SECURITY DEFINER functions.
--   * Policies call SECURITY DEFINER helpers (is_org_member, org_role_of, has_org_role) so a
--     policy on `memberships` never queries `memberships` through RLS (no recursion).
--   * The `org_role` of the *caller* is always read from `memberships`, never from client input.

------------------------------------------------------------------------------------------------
-- Types
------------------------------------------------------------------------------------------------

create type public.org_role as enum ('owner', 'admin', 'approver', 'member');

------------------------------------------------------------------------------------------------
-- Slugs that would collide with top-level routes (/[orgSlug]/... is a dynamic segment)
------------------------------------------------------------------------------------------------

create function public.reserved_org_slugs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'sign-in', 'sign-up', 'sign-out', 'auth', 'api', 'onboarding', 'invite', 'invitations',
    'settings', 'admin', 'app', 'login', 'logout', 'new', 'org', 'orgs', 'organizations',
    'dashboard', 'help', 'support', 'static', 'public', 'assets'
  ];
$$;

------------------------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------------------------

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 60),
  slug text not null unique
    check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 48)
    check (slug <> all (public.reserved_org_slugs())),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.memberships (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create index memberships_user_id_idx on public.memberships (user_id);

-- token_hash = lower hex of sha256(raw token as UTF-8). The raw token is shown once to the inviter
-- and never stored. accept_invitation() applies the same hash to the token it receives.
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  email text not null
    check (email = lower(email) and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  role public.org_role not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz
);

-- At most one pending (not accepted, not revoked) invitation per org and email.
create unique index invitations_one_pending_per_email
  on public.invitations (org_id, email)
  where accepted_at is null and revoked_at is null;

create index invitations_org_id_idx on public.invitations (org_id);

create function public.invitations_normalize_email()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.email := lower(btrim(new.email));
  return new;
end;
$$;

create trigger invitations_normalize_email
  before insert on public.invitations
  for each row execute function public.invitations_normalize_email();

------------------------------------------------------------------------------------------------
-- Role helpers (SECURITY DEFINER so policies can call them without recursing through RLS)
------------------------------------------------------------------------------------------------

create function public.org_role_of(org uuid)
returns public.org_role
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.memberships m
  where m.org_id = org and m.user_id = (select auth.uid());
$$;

create function public.is_org_member(org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = org and m.user_id = (select auth.uid())
  );
$$;

create function public.has_org_role(org uuid, roles public.org_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.org_role_of(org) = any (roles), false);
$$;

------------------------------------------------------------------------------------------------
-- Last-owner guard: an organization must always keep at least one owner.
------------------------------------------------------------------------------------------------

create function public.ensure_one_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or (tg_op = 'UPDATE' and new.role <> 'owner'))
     and exists (select 1 from public.organizations o where o.id = old.org_id) -- skip org cascade deletes
  then
    -- Serialize concurrent owner changes so two owners cannot demote each other at once.
    perform 1 from public.memberships m
      where m.org_id = old.org_id and m.role = 'owner'
      for update;

    if not exists (
      select 1 from public.memberships m
      where m.org_id = old.org_id and m.role = 'owner' and m.user_id <> old.user_id
    ) then
      raise exception 'last_owner';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger memberships_ensure_one_owner
  before update or delete on public.memberships
  for each row execute function public.ensure_one_owner();

------------------------------------------------------------------------------------------------
-- RPC: create_organization (atomic: organization + owner membership + unique slug)
------------------------------------------------------------------------------------------------

create function public.create_organization(org_name text)
returns public.organizations
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  clean_name text := btrim(org_name);
  base_slug text;
  candidate text;
  org public.organizations;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if clean_name is null or char_length(clean_name) not between 2 and 60 then
    raise exception 'invalid_organization_name';
  end if;

  -- Truncate first, then trim hyphens again: cutting at 40 characters can land on a hyphen,
  -- which the slug CHECK rejects (and would turn "-" + suffix into a double hyphen).
  base_slug := btrim(left(btrim(regexp_replace(lower(clean_name), '[^a-z0-9]+', '-', 'g'), '-'), 40), '-');
  if base_slug = '' then
    base_slug := 'workspace';
  end if;

  candidate := base_slug;
  if candidate = any (public.reserved_org_slugs()) then
    candidate := base_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  end if;

  loop
    begin
      insert into public.organizations (name, slug, created_by)
      values (clean_name, candidate, uid)
      returning * into org;
      exit;
    exception when unique_violation then
      candidate := base_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
    end;
  end loop;

  insert into public.memberships (org_id, user_id, role) values (org.id, uid, 'owner');

  return org;
end;
$$;

------------------------------------------------------------------------------------------------
-- RPC: accept_invitation (takes the RAW token; hashes it the same way the app does)
-- Error messages are stable codes the app maps to friendly text:
--   not_authenticated, invitation_not_found, invitation_email_mismatch, invitation_used,
--   invitation_revoked, invitation_expired, already_member
------------------------------------------------------------------------------------------------

create function public.accept_invitation(invitation_token text)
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
    raise exception 'invitation_email_mismatch';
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
    raise exception 'already_member';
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

------------------------------------------------------------------------------------------------
-- Privileges: start from nothing, grant only what the app needs
------------------------------------------------------------------------------------------------

revoke all on public.organizations, public.memberships, public.invitations from anon, authenticated;

grant select on public.organizations to authenticated;
grant update (name) on public.organizations to authenticated;

grant select on public.memberships to authenticated;
grant update (role) on public.memberships to authenticated;
grant delete on public.memberships to authenticated;

-- token_hash is deliberately not selectable by clients.
grant select (id, org_id, email, role, invited_by, created_at, expires_at, accepted_at, accepted_by, revoked_at)
  on public.invitations to authenticated;
grant insert (org_id, email, role, token_hash) on public.invitations to authenticated;
grant update (revoked_at) on public.invitations to authenticated;

revoke all on function public.reserved_org_slugs() from public, anon;
revoke all on function public.org_role_of(uuid) from public, anon;
revoke all on function public.is_org_member(uuid) from public, anon;
revoke all on function public.has_org_role(uuid, public.org_role[]) from public, anon;
revoke all on function public.create_organization(text) from public, anon;
revoke all on function public.accept_invitation(text) from public, anon;
revoke all on function public.ensure_one_owner() from public, anon, authenticated;
revoke all on function public.invitations_normalize_email() from public, anon, authenticated;

grant execute on function public.reserved_org_slugs() to authenticated;
grant execute on function public.org_role_of(uuid) to authenticated;
grant execute on function public.is_org_member(uuid) to authenticated;
grant execute on function public.has_org_role(uuid, public.org_role[]) to authenticated;
grant execute on function public.create_organization(text) to authenticated;
grant execute on function public.accept_invitation(text) to authenticated;

------------------------------------------------------------------------------------------------
-- Row Level Security
------------------------------------------------------------------------------------------------

alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.invitations enable row level security;

-- organizations: members read; owner/admin rename. No client insert/delete (create via RPC).
create policy organizations_select on public.organizations
  for select to authenticated
  using (public.is_org_member(id));

create policy organizations_update on public.organizations
  for update to authenticated
  using (public.has_org_role(id, array['owner', 'admin']::public.org_role[]))
  with check (public.has_org_role(id, array['owner', 'admin']::public.org_role[]));

-- memberships: members read the roster. Insert only via accept_invitation / create_organization.
create policy memberships_select on public.memberships
  for select to authenticated
  using (public.is_org_member(org_id));

-- Role changes: owners can change anyone; admins can change non-owners and cannot grant owner.
create policy memberships_update on public.memberships
  for update to authenticated
  using (
    public.org_role_of(org_id) = 'owner'
    or (public.org_role_of(org_id) = 'admin' and role <> 'owner')
  )
  with check (
    public.org_role_of(org_id) = 'owner'
    or (public.org_role_of(org_id) = 'admin' and role <> 'owner')
  );

-- Removal: anyone may leave; owner/admin may remove others; only owners may remove owners.
-- The last owner can never be removed (trigger).
create policy memberships_delete on public.memberships
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    or (
      public.has_org_role(org_id, array['owner', 'admin']::public.org_role[])
      and (role <> 'owner' or public.org_role_of(org_id) = 'owner')
    )
  );

-- invitations: owner/admin only. Only owners may invite owners.
create policy invitations_select on public.invitations
  for select to authenticated
  using (public.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));

create policy invitations_insert on public.invitations
  for insert to authenticated
  with check (
    public.has_org_role(org_id, array['owner', 'admin']::public.org_role[])
    and invited_by = (select auth.uid())
    and (role <> 'owner' or public.org_role_of(org_id) = 'owner')
  );

-- Revoke only: a pending invitation can be marked revoked, never un-revoked.
create policy invitations_revoke on public.invitations
  for update to authenticated
  using (
    public.has_org_role(org_id, array['owner', 'admin']::public.org_role[])
    and accepted_at is null
    and revoked_at is null
    and (role <> 'owner' or public.org_role_of(org_id) = 'owner')
  )
  with check (
    public.has_org_role(org_id, array['owner', 'admin']::public.org_role[])
    and accepted_at is null
    and revoked_at is not null
    and (role <> 'owner' or public.org_role_of(org_id) = 'owner')
  );

comment on table public.organizations is 'Tenant. Created only through create_organization().';
comment on table public.memberships is 'User-to-organization role. Written only by RPCs and role/removal policies.';
comment on table public.invitations is 'Copy-link invitations. token_hash is sha256 hex of the raw token; never selectable by clients.';
