-- Spec 001 rule 2: an organization always keeps at least one owner.
begin;
select plan(10);

select tests.create_user('cccccccc-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('cccccccc-0000-0000-0000-000000000002', 'admin@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('33333333-0000-0000-0000-000000000001', 'Org X', 'org-x', 'cccccccc-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('33333333-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000001', 'owner'),
  ('33333333-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000002', 'admin');

-- The guard is a trigger, so it applies even to the database owner.
select throws_ok(
  $$delete from public.memberships where user_id = 'cccccccc-0000-0000-0000-000000000001'$$,
  'P0001', 'last_owner', 'the trigger blocks deleting the last owner, even for superusers');
select throws_ok(
  $$update public.memberships set role = 'admin' where user_id = 'cccccccc-0000-0000-0000-000000000001'$$,
  'P0001', 'last_owner', 'the trigger blocks demoting the last owner');

-- As the owner through RLS ----------------------------------------------------------------
select tests.act_as('cccccccc-0000-0000-0000-000000000001');

select throws_ok(
  $$delete from public.memberships where user_id = 'cccccccc-0000-0000-0000-000000000001'$$,
  'P0001', 'last_owner', 'the sole owner cannot leave');
select throws_ok(
  $$update public.memberships set role = 'member' where user_id = 'cccccccc-0000-0000-0000-000000000001'$$,
  'P0001', 'last_owner', 'the sole owner cannot demote themselves');

select results_eq(
  $$update public.memberships set role = 'owner' where user_id = 'cccccccc-0000-0000-0000-000000000002' returning role::text$$,
  $$values ('owner')$$, 'the owner promotes the admin to a second owner');
select results_eq(
  $$delete from public.memberships where user_id = 'cccccccc-0000-0000-0000-000000000001' returning user_id::text$$,
  $$values ('cccccccc-0000-0000-0000-000000000001')$$, 'with a second owner, the first owner can leave');

-- Now the former admin is the sole owner -------------------------------------------------
reset role;
select tests.act_as('cccccccc-0000-0000-0000-000000000002');

select throws_ok(
  $$delete from public.memberships where user_id = 'cccccccc-0000-0000-0000-000000000002'$$,
  'P0001', 'last_owner', 'the new sole owner cannot leave either');

-- Known limitation, pinned on purpose: deleting an auth user who is the sole owner fails.
-- Account deletion is out of scope for spec 001; when it is added, transfer ownership or delete
-- the organization first. Changing this behavior should be a deliberate decision, not an accident.
reset role;
select throws_ok(
  $$delete from auth.users where id = 'cccccccc-0000-0000-0000-000000000002'$$,
  'P0001', 'last_owner', 'deleting the sole owner''s account is blocked until ownership is handled');

-- Deleting the whole organization must still work (cascade is not blocked) ----------------
reset role;
select lives_ok(
  $$delete from public.organizations where id = '33333333-0000-0000-0000-000000000001'$$,
  'deleting an organization is not blocked by the last-owner guard');
select results_eq(
  $$select count(*)::int from public.memberships where org_id = '33333333-0000-0000-0000-000000000001'$$,
  $$values (0)$$, 'memberships were removed with the organization');

select * from finish();
rollback;
