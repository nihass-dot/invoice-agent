-- Spec 001: creating an organization makes the caller its owner, with a unique, route-safe slug.
begin;
select plan(15);

select tests.create_user('dddddddd-0000-0000-0000-000000000001', 'alice@example.com');
select tests.create_user('dddddddd-0000-0000-0000-000000000002', 'bob@example.com');

-- anonymous --------------------------------------------------------------------------------
select tests.act_as_anon();
select throws_ok($$select public.create_organization('Acme')$$, '42501', null, 'anon cannot create an organization');

-- alice ------------------------------------------------------------------------------------
reset role;
select tests.act_as('dddddddd-0000-0000-0000-000000000001');

select results_eq($$select slug from public.create_organization('  Acme Corp!  ')$$, $$values ('acme-corp')$$, 'slug is generated from the name');
select results_eq(
  $$select m.role::text from public.memberships m join public.organizations o on o.id = m.org_id where o.slug = 'acme-corp'$$,
  $$values ('owner')$$, 'the creator becomes the owner');
select results_eq($$select name from public.organizations where slug = 'acme-corp'$$, $$values ('Acme Corp!')$$, 'the name is stored trimmed');
select results_eq(
  $$select created_by = 'dddddddd-0000-0000-0000-000000000001'::uuid from public.organizations where slug = 'acme-corp'$$,
  $$values (true)$$, 'created_by is the caller');

-- bob --------------------------------------------------------------------------------------
reset role;
select tests.act_as('dddddddd-0000-0000-0000-000000000002');

select matches(
  (select slug from public.create_organization('Acme Corp')),
  '^acme-corp-[0-9a-f]{6}$', 'a colliding slug gets a random suffix');
select results_eq($$select slug from public.create_organization('!!!')$$, $$values ('workspace')$$, 'a name with no letters falls back to "workspace"');
-- A user may create 2 organizations: forget who created the earlier ones, so the next two can be tried.
reset role;
update public.organizations set created_by = null where created_by = 'dddddddd-0000-0000-0000-000000000002';
select tests.act_as('dddddddd-0000-0000-0000-000000000002');
select matches(
  (select slug from public.create_organization('Sign In')),
  '^sign-in-[0-9a-f]{6}$', 'a slug that collides with a route is suffixed');
select results_eq(
  $$select char_length(slug) from public.create_organization(repeat('a', 60))$$,
  $$values (40)$$, 'long names produce a bounded slug');
-- A user may create 2 organizations: forget who created the earlier ones, so the next two can be tried.
reset role;
update public.organizations set created_by = null where created_by = 'dddddddd-0000-0000-0000-000000000002';
select tests.act_as('dddddddd-0000-0000-0000-000000000002');
-- 39 letters, a space, then more text: truncating the slug at 40 characters lands on the hyphen.
select results_eq(
  $$select slug from public.create_organization(repeat('a', 39) || ' bcd')$$,
  $$select repeat('a', 39)$$, 'truncating a long slug never leaves a trailing hyphen');
select matches(
  (select slug from public.create_organization(repeat('a', 39) || ' bcd')),
  '^a{39}-[0-9a-f]{6}$', 'a colliding truncated slug gets a clean single-hyphen suffix');
select throws_ok($$select public.create_organization('A')$$, 'P0001', 'invalid_organization_name', 'too-short names are rejected');
select throws_ok($$select public.create_organization(repeat('a', 61))$$, 'P0001', 'invalid_organization_name', 'too-long names are rejected');
select throws_ok($$select public.create_organization(null)$$, 'P0001', 'invalid_organization_name', 'a null name is rejected');
select results_eq($$select count(*)::int from public.memberships$$, $$values (6)$$, 'one user can own several organizations');

select * from finish();
rollback;
