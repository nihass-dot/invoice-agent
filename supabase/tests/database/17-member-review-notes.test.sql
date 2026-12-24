-- Issue #28: the low-severity notes from the spec 001 T7 review, at the database layer.
-- Posting a member's current role changes no row for someone who may not change roles (the app answers `forbidden`),
-- every member of an organization sees the roster's emails (the decision in spec 001's plan), and an account with no
-- email address appears in the roster with a null email.
begin;
select plan(12);

select tests.create_user('f5f5f5f5-0000-0000-0000-000000000001', 'rn28-owner@example.com');
select tests.create_user('f5f5f5f5-0000-0000-0000-000000000002', 'rn28-admin@example.com');
select tests.create_user('f5f5f5f5-0000-0000-0000-000000000003', 'rn28-approver@example.com');
select tests.create_user('f5f5f5f5-0000-0000-0000-000000000004', 'rn28-member@example.com');
select tests.create_user('f5f5f5f5-0000-0000-0000-000000000005', 'rn28-outsider@example.com');
-- A phone-only account: no email address.
insert into auth.users (id, phone, aud, role) values ('f5f5f5f5-0000-0000-0000-000000000006', '15550100006', 'authenticated', 'authenticated');

insert into public.organizations (id, name, slug, created_by) values
  ('a5a5a5a5-0000-0000-0000-000000000001', 'Org Roster', 'org-roster-28', 'f5f5f5f5-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('a5a5a5a5-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000001', 'owner'),
  ('a5a5a5a5-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000002', 'admin'),
  ('a5a5a5a5-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000003', 'approver'),
  ('a5a5a5a5-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000004', 'member'),
  ('a5a5a5a5-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000006', 'member');

-- How many rows an update of a membership's role to the value it already has touches, as the given user.
create function pg_temp.same_role_update(actor uuid, target uuid) returns integer language plpgsql as $$
declare n integer;
begin
  perform tests.act_as(actor);
  update public.memberships m set role = m.role
   where m.org_id = 'a5a5a5a5-0000-0000-0000-000000000001' and m.user_id = target;
  get diagnostics n = row_count;
  reset role;
  return n;
end;
$$;

-- Posting the current role ----------------------------------------------------------------------------
select is(pg_temp.same_role_update('f5f5f5f5-0000-0000-0000-000000000004', 'f5f5f5f5-0000-0000-0000-000000000003'), 0,
  'a plain member re-posting another member''s current role changes no row');
select is(pg_temp.same_role_update('f5f5f5f5-0000-0000-0000-000000000004', 'f5f5f5f5-0000-0000-0000-000000000004'), 0,
  'a plain member re-posting their own current role changes no row');
select is(pg_temp.same_role_update('f5f5f5f5-0000-0000-0000-000000000003', 'f5f5f5f5-0000-0000-0000-000000000004'), 0,
  'an approver re-posting a member''s current role changes no row');
select is(pg_temp.same_role_update('f5f5f5f5-0000-0000-0000-000000000002', 'f5f5f5f5-0000-0000-0000-000000000001'), 0,
  'an admin re-posting an owner''s current role changes no row');
select is(pg_temp.same_role_update('f5f5f5f5-0000-0000-0000-000000000002', 'f5f5f5f5-0000-0000-0000-000000000004'), 1,
  'an admin may write a member''s current role (allowed, and harmless)');
select is((select role::text from public.memberships where user_id = 'f5f5f5f5-0000-0000-0000-000000000004'), 'member',
  'and the role is unchanged');

-- Who sees the roster's emails ---------------------------------------------------------------------------
select tests.act_as('f5f5f5f5-0000-0000-0000-000000000004');
select is((select count(member_email)::int from public.list_members('a5a5a5a5-0000-0000-0000-000000000001')), 4,
  'a plain member sees every email in the roster');
reset role;
select tests.act_as('f5f5f5f5-0000-0000-0000-000000000003');
select is((select count(member_email)::int from public.list_members('a5a5a5a5-0000-0000-0000-000000000001')), 4,
  'an approver sees every email in the roster');
reset role;
select tests.act_as('f5f5f5f5-0000-0000-0000-000000000002');
select ok((select bool_and(member_email like 'rn28-%') from public.list_members('a5a5a5a5-0000-0000-0000-000000000001') where member_email is not null),
  'an admin sees the same emails');
reset role;
select tests.act_as('f5f5f5f5-0000-0000-0000-000000000005');
select throws_ok($$select * from public.list_members('a5a5a5a5-0000-0000-0000-000000000001')$$, '42501', 'forbidden',
  'someone outside the organization sees no roster at all');
reset role;

-- An account without an email ----------------------------------------------------------------------------
select tests.act_as('f5f5f5f5-0000-0000-0000-000000000001');
select is((select count(*)::int from public.list_members('a5a5a5a5-0000-0000-0000-000000000001')), 5,
  'an account without an email is still in the roster');
select is((select member_email from public.list_members('a5a5a5a5-0000-0000-0000-000000000001') where member_id = 'f5f5f5f5-0000-0000-0000-000000000006'), null,
  'and its email is null, so the app must handle a null email');
reset role;

select * from finish();
rollback;
