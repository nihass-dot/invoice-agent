-- Spec 001 (T4 review): limit organization creation.
--
-- Any signed-in user could create unlimited organizations, filling the tenant tables with junk
-- and, because a taken slug visibly gets a random suffix, probing which slugs exist. Each user can
-- now create at most 10 organizations (counted by created_by, so leaving one does not reset it).
-- Validation still runs first, so a bad name keeps its specific error.
--
-- `create or replace` keeps the existing grants (execute for `authenticated` only).
-- A rate limit in the action (Redis) is the next layer, planned with the rest of the abuse controls.

create or replace function public.create_organization(org_name text)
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

  -- Bound how many organizations one user can create (see the comment above this function).
  if (select count(*) from public.organizations where created_by = uid) >= 10 then
    raise exception 'organization_limit_reached';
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
