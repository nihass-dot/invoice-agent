-- Spec 001 T7: members can see who is in their organization (with emails, which clients cannot
-- read from auth.users directly); nobody else can.
begin;
select plan(9);

select tests.create_user('88888888-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('88888888-0000-0000-0000-000000000002', 'admin@example.com');
select tests.create_user('88888888-0000-0000-0000-000000000003', 'zed@example.com');
select tests.create_user('88888888-0000-0000-0000-000000000004', 'amy@example.com');
select tests.create_user('88888888-0000-0000-0000-000000000005', 'stranger@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('66666666-0000-0000-0000-000000000001', 'Org X', 'org-x', '88888888-0000-0000-0000-000000000001'),
  ('66666666-0000-0000-0000-000000000002', 'Org Y', 'org-y', '88888888-0000-0000-0000-000000000005');
insert into public.memberships (org_id, user_id, role) values
  ('66666666-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000001', 'owner'),
  ('66666666-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000002', 'admin'),
  ('66666666-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000003', 'member'),
  ('66666666-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000004', 'member'),
  ('66666666-0000-0000-0000-000000000002', '88888888-0000-0000-0000-000000000005', 'owner');

select tests.act_as_anon();
select throws_ok(
  $$select * from public.list_members('66666666-0000-0000-0000-000000000001')$$,
  '42501', null, 'anon cannot list members');
reset role;

-- a plain member can see the whole roster: owner first, then by role, then by email
select tests.act_as('88888888-0000-0000-0000-000000000003');
select results_eq(
  $$select member_email, member_role::text from public.list_members('66666666-0000-0000-0000-000000000001')$$,
  $$values ('owner@example.com', 'owner'), ('admin@example.com', 'admin'), ('amy@example.com', 'member'), ('zed@example.com', 'member')$$,
  'a member sees every member, ordered by role then email');
select results_eq(
  $$select member_id = '88888888-0000-0000-0000-000000000001'::uuid from public.list_members('66666666-0000-0000-0000-000000000001') limit 1$$,
  $$values (true)$$, 'rows carry the user id');
select is_empty(
  $$select 1 from public.list_members('66666666-0000-0000-0000-000000000001') where joined_at is null$$,
  'every row has a join date');
reset role;

-- someone in another organization learns nothing about this one
select tests.act_as('88888888-0000-0000-0000-000000000005');
select throws_ok(
  $$select * from public.list_members('66666666-0000-0000-0000-000000000001')$$,
  '42501', 'forbidden', 'a non-member cannot list another organization');
select throws_ok(
  $$select * from public.list_members('77777777-0000-0000-0000-000000000009')$$,
  '42501', 'forbidden', 'an unknown organization looks the same as one you are not in');
select results_eq(
  $$select member_email from public.list_members('66666666-0000-0000-0000-000000000002')$$,
  $$values ('stranger@example.com')$$, 'they see only the roster of their own organization');
reset role;

select is(has_function_privilege('anon', 'public.list_members(uuid)', 'execute'), false, 'anon has no execute privilege');
select is(has_function_privilege('authenticated', 'public.list_members(uuid)', 'execute'), true, 'authenticated has execute privilege');

select * from finish();
rollback;
