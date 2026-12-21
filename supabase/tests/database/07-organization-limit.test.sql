-- Spec 001: a user can create a limited number of organizations (10), so organization creation
-- cannot be used to flood the tenant tables or to probe for taken slugs at scale.
begin;
select plan(6);

select tests.create_user('eeeeeeee-0000-0000-0000-000000000001', 'alice@example.com');
select tests.create_user('eeeeeeee-0000-0000-0000-000000000002', 'bob@example.com');

select tests.act_as('eeeeeeee-0000-0000-0000-000000000001');

select lives_ok(
  $$select public.create_organization('Org ' || n) from generate_series(1, 10) as n$$,
  'a user can create 10 organizations');
select throws_ok(
  $$select public.create_organization('One too many')$$,
  'P0001', 'organization_limit_reached', 'the 11th organization is rejected');
select results_eq(
  $$select count(*)::int from public.organizations where created_by = 'eeeeeeee-0000-0000-0000-000000000001'$$,
  $$values (10)$$, 'the rejected call created nothing');

-- The limit counts organizations the user created, not ones they merely joined.
reset role;
select tests.act_as('eeeeeeee-0000-0000-0000-000000000002');
select lives_ok($$select public.create_organization('Bob Co')$$, 'another user is unaffected');

reset role;
select tests.act_as('eeeeeeee-0000-0000-0000-000000000001');
-- Validation still comes first, so a bad name gets the helpful message.
select throws_ok(
  $$select public.create_organization('a')$$,
  'P0001', 'invalid_organization_name', 'an invalid name is reported as such, even at the limit');
reset role;
select tests.act_as_anon();
select throws_ok($$select public.create_organization('Anon')$$, '42501', null, 'anon still cannot create');

select * from finish();
rollback;
