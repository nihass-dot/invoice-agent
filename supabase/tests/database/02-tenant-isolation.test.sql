-- Spec 001 acceptance: a user in org X can never read or change org Y's data.
begin;
select plan(14);

select tests.create_user('aaaaaaaa-0000-0000-0000-000000000001', 'alice@example.com');
select tests.create_user('aaaaaaaa-0000-0000-0000-000000000002', 'bob@example.com');
select tests.create_user('aaaaaaaa-0000-0000-0000-000000000003', 'carol@example.com');
select tests.create_user('aaaaaaaa-0000-0000-0000-000000000004', 'dave@example.com');

-- Org X: alice (owner), carol (member). Org Y: bob (owner). Dave belongs to nothing.
insert into public.organizations (id, name, slug, created_by) values
  ('11111111-0000-0000-0000-000000000001', 'Org X', 'org-x', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('11111111-0000-0000-0000-000000000002', 'Org Y', 'org-y', 'aaaaaaaa-0000-0000-0000-000000000002');
insert into public.memberships (org_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000003', 'member'),
  ('11111111-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', 'owner');
insert into public.invitations (org_id, email, role, token_hash, invited_by) values
  ('11111111-0000-0000-0000-000000000001', 'x-guest@example.com', 'member', repeat('a', 64), 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('11111111-0000-0000-0000-000000000002', 'y-guest@example.com', 'member', repeat('b', 64), 'aaaaaaaa-0000-0000-0000-000000000002');

-- alice (org X owner) ----------------------------------------------------------------------
select tests.act_as('aaaaaaaa-0000-0000-0000-000000000001');

select results_eq($$select slug from public.organizations order by slug$$, $$values ('org-x')$$, 'alice sees only org X');
select results_eq($$select count(*)::int from public.memberships$$, $$values (2)$$, 'alice sees only org X members');
select results_eq($$select count(*)::int from public.invitations$$, $$values (1)$$, 'alice sees only org X invitations');
select is_empty($$update public.organizations set name = 'hacked' where id = '11111111-0000-0000-0000-000000000002' returning 1$$, 'alice cannot rename org Y');
select is_empty($$delete from public.memberships where org_id = '11111111-0000-0000-0000-000000000002' returning 1$$, 'alice cannot remove org Y members');
select throws_ok(
  $$insert into public.invitations (org_id, email, role, token_hash) values ('11111111-0000-0000-0000-000000000002', 'evil@example.com', 'member', repeat('c', 64))$$,
  '42501', null, 'alice cannot invite people into org Y');

-- carol (org X member) ---------------------------------------------------------------------
reset role;
select tests.act_as('aaaaaaaa-0000-0000-0000-000000000003');

select results_eq($$select count(*)::int from public.memberships$$, $$values (2)$$, 'a member sees the org X roster');
select results_eq($$select count(*)::int from public.invitations$$, $$values (0)$$, 'a plain member cannot see invitations');

-- dave (no organization) -------------------------------------------------------------------
reset role;
select tests.act_as('aaaaaaaa-0000-0000-0000-000000000004');

select results_eq($$select count(*)::int from public.organizations$$, $$values (0)$$, 'dave sees no organizations');
select results_eq($$select count(*)::int from public.memberships$$, $$values (0)$$, 'dave sees no memberships');
select results_eq($$select count(*)::int from public.invitations$$, $$values (0)$$, 'dave sees no invitations');
select throws_ok(
  $$insert into public.memberships (org_id, user_id, role) values ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000004', 'owner')$$,
  '42501', null, 'dave cannot add himself to an organization');

-- anonymous --------------------------------------------------------------------------------
reset role;
select tests.act_as_anon();

select throws_ok($$select * from public.organizations$$, '42501', null, 'anon cannot read organizations');
select throws_ok($$select * from public.memberships$$, '42501', null, 'anon cannot read memberships');

select * from finish();
rollback;
