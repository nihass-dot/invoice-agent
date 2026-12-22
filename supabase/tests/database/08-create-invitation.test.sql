-- Spec 001 T5: create_invitation checks the caller's role, refuses existing members, replaces any
-- earlier unaccepted invitation (expired ones included) and stores only the token hash.
begin;
select plan(27);

select tests.create_user('ffffffff-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('ffffffff-0000-0000-0000-000000000002', 'admin@example.com');
select tests.create_user('ffffffff-0000-0000-0000-000000000003', 'approver@example.com');
select tests.create_user('ffffffff-0000-0000-0000-000000000004', 'member@example.com');
select tests.create_user('ffffffff-0000-0000-0000-000000000005', 'stranger@example.com');
select tests.create_user('ffffffff-0000-0000-0000-000000000006', 'owner2@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('44444444-0000-0000-0000-000000000001', 'Org X', 'org-x', 'ffffffff-0000-0000-0000-000000000001'),
  ('44444444-0000-0000-0000-000000000002', 'Org Y', 'org-y', 'ffffffff-0000-0000-0000-000000000006');
insert into public.memberships (org_id, user_id, role) values
  ('44444444-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-000000000001', 'owner'),
  ('44444444-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-000000000002', 'admin'),
  ('44444444-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-000000000003', 'approver'),
  ('44444444-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-000000000004', 'member'),
  ('44444444-0000-0000-0000-000000000002', 'ffffffff-0000-0000-0000-000000000006', 'owner');

-- anonymous --------------------------------------------------------------------------------
select tests.act_as_anon();
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'a@example.com', 'member', repeat('a', 64))$$,
  '42501', null, 'anon cannot create invitations');
reset role;

-- owner ------------------------------------------------------------------------------------
select tests.act_as('ffffffff-0000-0000-0000-000000000001');

-- The raw token is "raw-secret-token"; only its sha256 hex is ever sent to the database.
select results_eq(
  $$select inv_email, inv_role::text, inv_expires_at > now() + interval '6 days 23 hours' and inv_expires_at < now() + interval '7 days 1 minute'
    from public.create_invitation('44444444-0000-0000-0000-000000000001', '  New.Person@Example.com ', 'member',
      encode(sha256(convert_to('raw-secret-token', 'UTF8')), 'hex'))$$,
  $$values ('new.person@example.com', 'member', true)$$,
  'creates an invitation: email trimmed and lowercased, expires in 7 days');

-- token_hash is not selectable by clients, so inspect it as the table owner.
reset role;
select results_eq(
  $$select token_hash = encode(sha256(convert_to('raw-secret-token', 'UTF8')), 'hex'), invited_by = 'ffffffff-0000-0000-0000-000000000001'::uuid, accepted_at is null and revoked_at is null
    from public.invitations where email = 'new.person@example.com'$$,
  $$values (true, true, true)$$,
  'stores the hash (not the token), the inviter, and a pending state');
select is_empty(
  $$select 1 from public.invitations where token_hash = 'raw-secret-token' or email = 'raw-secret-token'$$,
  'the raw token is stored nowhere');
select tests.act_as('ffffffff-0000-0000-0000-000000000001');
select throws_ok(
  $$select token_hash from public.create_invitation('44444444-0000-0000-0000-000000000001', 'x1@example.com', 'member', repeat('1', 64))$$,
  '42703', null, 'the function never returns the token hash');

-- replacing a pending invitation
select lives_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'new.person@example.com', 'admin', repeat('b', 64))$$,
  'a second invitation for the same email is accepted');
select results_eq(
  $$select count(*)::int, count(*) filter (where role = 'admin')::int from public.invitations
    where org_id = '44444444-0000-0000-0000-000000000001' and email = 'new.person@example.com' and revoked_at is null and accepted_at is null$$,
  $$values (1, 1)$$, 'exactly one pending invitation remains, and it is the new one');
select results_eq(
  $$select count(*)::int from public.invitations where email = 'new.person@example.com' and revoked_at is not null$$,
  $$values (1)$$, 'the earlier invitation was revoked');

-- an expired but never revoked invitation must not block a new one
reset role;
insert into public.invitations (org_id, email, role, token_hash, expires_at)
  values ('44444444-0000-0000-0000-000000000001', 'late@example.com', 'member', repeat('c', 64), now() - interval '1 day');
select tests.act_as('ffffffff-0000-0000-0000-000000000001');
select lives_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'late@example.com', 'member', repeat('d', 64))$$,
  'an expired, unrevoked invitation does not block a new one');
select results_eq(
  $$select count(*)::int from public.invitations where email = 'late@example.com' and revoked_at is not null$$,
  $$values (1)$$, 'the expired invitation was revoked');

-- an accepted invitation is history, not pending: it is left alone
reset role;
insert into public.invitations (org_id, email, role, token_hash, accepted_at, accepted_by)
  values ('44444444-0000-0000-0000-000000000001', 'done@example.com', 'member', repeat('e', 64), now(), 'ffffffff-0000-0000-0000-000000000005');
select tests.act_as('ffffffff-0000-0000-0000-000000000001');
select lives_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'done@example.com', 'member', repeat('f', 64))$$,
  'a new invitation can follow an accepted one');
reset role;
select results_eq(
  $$select revoked_at is null from public.invitations where token_hash = repeat('e', 64)$$,
  $$values (true)$$, 'the accepted invitation was not touched');
select tests.act_as('ffffffff-0000-0000-0000-000000000001');

-- an owner may invite an owner
select lives_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'coowner@example.com', 'owner', repeat('9', 64))$$,
  'an owner can invite an owner');

-- already a member (case-insensitive)
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'MEMBER@example.com', 'member', repeat('7', 64))$$,
  'P0001', 'already_member', 'an existing member cannot be invited');
reset role;
select is_empty(
  $$select 1 from public.invitations where token_hash = repeat('7', 64)$$, 'no invitation was created for an existing member');
select tests.act_as('ffffffff-0000-0000-0000-000000000001');

-- validation
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'not-an-email', 'member', repeat('6', 64))$$,
  'P0001', 'invalid_email', 'an invalid email is rejected');
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'ok@example.com', 'member', 'not-a-hash')$$,
  'P0001', 'invalid_token_hash', 'a malformed token hash is rejected');

-- the owner of another organization has no power here
reset role;
select tests.act_as('ffffffff-0000-0000-0000-000000000006');
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'cross@example.com', 'member', repeat('5', 64))$$,
  '42501', 'forbidden', 'an owner of another organization cannot invite here');

-- admin ------------------------------------------------------------------------------------
reset role;
select tests.act_as('ffffffff-0000-0000-0000-000000000002');
select lives_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'fromadmin@example.com', 'approver', repeat('4', 64))$$,
  'an admin can invite below owner');
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'adminowner@example.com', 'owner', repeat('3', 64))$$,
  '42501', 'forbidden', 'an admin cannot invite an owner');

-- an admin must not replace (and so revoke) a pending owner invitation: RLS forbids revoking it
reset role;
insert into public.invitations (org_id, email, role, token_hash)
  values ('44444444-0000-0000-0000-000000000001', 'pendingowner@example.com', 'owner', repeat('8', 64));
select tests.act_as('ffffffff-0000-0000-0000-000000000002');
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'pendingowner@example.com', 'member', repeat('0', 64))$$,
  '42501', 'forbidden', 'an admin cannot replace a pending owner invitation');
reset role;
select results_eq(
  $$select revoked_at is null, (select count(*)::int from public.invitations where token_hash = repeat('0', 64))
    from public.invitations where token_hash = repeat('8', 64)$$,
  $$values (true, 0)$$, 'the owner invitation is still pending and nothing replaced it');

-- approver, member, stranger ---------------------------------------------------------------
reset role;
select tests.act_as('ffffffff-0000-0000-0000-000000000003');
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'a1@example.com', 'member', repeat('2', 64))$$,
  '42501', 'forbidden', 'an approver cannot invite');
reset role;
select tests.act_as('ffffffff-0000-0000-0000-000000000004');
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'a2@example.com', 'member', repeat('2', 64))$$,
  '42501', 'forbidden', 'a member cannot invite');
reset role;
select tests.act_as('ffffffff-0000-0000-0000-000000000005');
select throws_ok(
  $$select * from public.create_invitation('44444444-0000-0000-0000-000000000001', 'a3@example.com', 'member', repeat('2', 64))$$,
  '42501', 'forbidden', 'a stranger cannot invite');
select throws_ok(
  $$select * from public.create_invitation('99999999-0000-0000-0000-000000000009', 'a4@example.com', 'member', repeat('2', 64))$$,
  '42501', 'forbidden', 'an unknown organization looks the same as one you are not in');

-- nothing above leaked an invitation for people who were refused
reset role;
select is_empty(
  $$select 1 from public.invitations where email in ('a1@example.com','a2@example.com','a3@example.com','a4@example.com','cross@example.com','adminowner@example.com')$$,
  'refused attempts created no invitations');

select * from finish();
rollback;
