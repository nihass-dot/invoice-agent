-- /healthz is the web app's health check (spec 006 rule 17). An organization with that name could never open its pages.
create or replace function public.reserved_org_slugs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'sign-in', 'sign-up', 'sign-out', 'auth', 'api', 'onboarding', 'invite', 'invitations',
    'settings', 'admin', 'app', 'login', 'logout', 'new', 'org', 'orgs', 'organizations',
    'dashboard', 'help', 'support', 'static', 'public', 'assets', 'healthz'
  ];
$$;
