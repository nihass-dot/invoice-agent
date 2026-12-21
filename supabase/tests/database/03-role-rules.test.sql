-- Spec 001 rules 7: who may invite, change roles, remove members, rename, and revoke.
begin;
select plan(23);

select tests.create_user('bbbbbbbb-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('bbbbbbbb-0000-0000-0000-000000000002', 'admin@example.com');
select tests.create_user('bbbbbbbb-0000-0000-0000-000000000003', 'approver@example.com');
select tests.create_user('bbbbbbbb-0000-0000-0000-000000000004', 'member@example.com');
select tests.create_user('bbbbbbbb-0000-0000-0000-000000000005', 'member2@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('22222222-0000-0000-0000-000000000001', 'Org X', 'org-x', 'bbbbbbbb-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('22222222-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', 'owner'),
  ('22222222-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'admin'),
  ('22222222-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000003', 'approver'),
  ('22222222-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000004', 'member'),
  ('22222222-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000005', 'member');

-- member -----------------------------------------------------------------------------------
select tests.act_as('bbbbbbbb-0000-0000-0000-000000000004');

select throws_ok(
  $$insert into public.invitations (org_id, email, role, token_hash) values ('22222222-0000-0000-0000-000000000001', 'n1@example.com', 'member', repeat('1', 64))$$,
  '42501', null, 'a member cannot invite');
select is_empty($$update public.memberships set role = 'admin' where user_id = 'bbbbbbbb-0000-0000-0000-000000000004' returning 1$$, 'a member cannot promote themselves');
select is_empty($$update public.organizations set name = 'nope' where id = '22222222-0000-0000-0000-000000000001' returning 1$$, 'a member cannot rename the org');
select is_empty($$delete from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000003' returning 1$$, 'a member cannot remove others');

-- approver ---------------------------------------------------------------------------------
reset role;
select tests.act_as('bbbbbbbb-0000-0000-0000-000000000003');

select throws_ok(
  $$insert into public.invitations (org_id, email, role, token_hash) values ('22222222-0000-0000-0000-000000000001', 'n1@example.com', 'member', repeat('1', 64))$$,
  '42501', null, 'an approver cannot invite');

-- admin ------------------------------------------------------------------------------------
reset role;
select tests.act_as('bbbbbbbb-0000-0000-0000-000000000002');

select lives_ok(
  $$insert into public.invitations (org_id, email, role, token_hash) values ('22222222-0000-0000-0000-000000000001', 'n2@example.com', 'member', repeat('2', 64))$$,
  'an admin can invite a member');
select throws_ok(
  $$insert into public.invitations (org_id, email, role, token_hash) values ('22222222-0000-0000-0000-000000000001', 'n3@example.com', 'owner', repeat('3', 64))$$,
  '42501', null, 'an admin cannot invite an owner');
select throws_ok(
  $$insert into public.invitations (org_id, email, role, token_hash, invited_by) values ('22222222-0000-0000-0000-000000000001', 'n5@example.com', 'member', repeat('5', 64), 'bbbbbbbb-0000-0000-0000-000000000001')$$,
  '42501', null, 'clients cannot spoof invited_by');
select throws_ok(
  $$insert into public.invitations (org_id, email, role, token_hash, expires_at) values ('22222222-0000-0000-0000-000000000001', 'n6@example.com', 'member', repeat('6', 64), now() + interval '10 years')$$,
  '42501', null, 'clients cannot choose the expiry');
select results_eq(
  $$update public.memberships set role = 'approver' where user_id = 'bbbbbbbb-0000-0000-0000-000000000004' returning role::text$$,
  $$values ('approver')$$, 'an admin can change a member''s role');
select throws_ok(
  $$update public.memberships set role = 'owner' where user_id = 'bbbbbbbb-0000-0000-0000-000000000004'$$,
  '42501', null, 'an admin cannot grant owner');
select is_empty($$update public.memberships set role = 'member' where user_id = 'bbbbbbbb-0000-0000-0000-000000000001' returning 1$$, 'an admin cannot change an owner');
select is_empty($$delete from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000001' returning 1$$, 'an admin cannot remove an owner');
select results_eq(
  $$delete from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000003' returning user_id::text$$,
  $$values ('bbbbbbbb-0000-0000-0000-000000000003')$$, 'an admin can remove an approver');
select throws_ok(
  $$update public.organizations set slug = 'hijacked' where id = '22222222-0000-0000-0000-000000000001'$$,
  '42501', null, 'the slug cannot be changed');
select results_eq(
  $$update public.organizations set name = 'Org X Renamed' where id = '22222222-0000-0000-0000-000000000001' returning name$$,
  $$values ('Org X Renamed')$$, 'an admin can rename the org');
select results_eq(
  $$update public.invitations set revoked_at = now() where email = 'n2@example.com' returning email$$,
  $$values ('n2@example.com')$$, 'an admin can revoke a pending invitation');
select is_empty($$update public.invitations set revoked_at = null where email = 'n2@example.com' returning 1$$, 'a revoked invitation cannot be un-revoked');

-- owner ------------------------------------------------------------------------------------
reset role;
select tests.act_as('bbbbbbbb-0000-0000-0000-000000000001');

select lives_ok(
  $$insert into public.invitations (org_id, email, role, token_hash) values ('22222222-0000-0000-0000-000000000001', 'n4@example.com', 'owner', repeat('4', 64))$$,
  'an owner can invite an owner');
select results_eq(
  $$select expires_at between now() + interval '6 days 23 hours' and now() + interval '7 days 1 hour' from public.invitations where email = 'n4@example.com'$$,
  $$values (true)$$, 'invitations expire after 7 days by default');
select results_eq(
  $$update public.memberships set role = 'owner' where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' returning role::text$$,
  $$values ('owner')$$, 'an owner can promote an admin to owner');
select results_eq(
  $$delete from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000004' returning user_id::text$$,
  $$values ('bbbbbbbb-0000-0000-0000-000000000004')$$, 'an owner can remove a member');

-- leaving ----------------------------------------------------------------------------------
reset role;
select tests.act_as('bbbbbbbb-0000-0000-0000-000000000005');

select results_eq(
  $$delete from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000005' returning user_id::text$$,
  $$values ('bbbbbbbb-0000-0000-0000-000000000005')$$, 'a member can leave the organization');

select * from finish();
rollback;
