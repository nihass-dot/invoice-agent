-- Spec 001 rules 4-6: copy-link invitations are single-use, expiring, revocable, and email-bound.
begin;
select plan(13);

select tests.create_user('eeeeeeee-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('eeeeeeee-0000-0000-0000-000000000002', 'b@example.com');
select tests.create_user('eeeeeeee-0000-0000-0000-000000000003', 'c@example.com');
select tests.create_user('eeeeeeee-0000-0000-0000-000000000004', 'u@example.com', false); -- email not confirmed
select tests.create_user('eeeeeeee-0000-0000-0000-000000000005', 'Mixed@Example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('44444444-0000-0000-0000-000000000001', 'Org X', 'org-x', 'eeeeeeee-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('44444444-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'owner');

-- Invitations store only sha256-hex of the raw token (the app must hash the same way).
insert into public.invitations (org_id, email, role, token_hash, invited_by, expires_at, revoked_at) values
  ('44444444-0000-0000-0000-000000000001', 'b@example.com',     'approver', encode(sha256('tok-b'::bytea), 'hex'),       'eeeeeeee-0000-0000-0000-000000000001', now() + interval '7 days', null),
  ('44444444-0000-0000-0000-000000000001', 'c@example.com',     'member',   encode(sha256('tok-expired'::bytea), 'hex'), 'eeeeeeee-0000-0000-0000-000000000001', now() - interval '1 day',  null),
  ('44444444-0000-0000-0000-000000000001', 'c@example.com',     'member',   encode(sha256('tok-revoked'::bytea), 'hex'), 'eeeeeeee-0000-0000-0000-000000000001', now() + interval '7 days', now()),
  ('44444444-0000-0000-0000-000000000001', 'mixed@example.com', 'member',   encode(sha256('tok-mixed'::bytea), 'hex'),   'eeeeeeee-0000-0000-0000-000000000001', now() + interval '7 days', null),
  ('44444444-0000-0000-0000-000000000001', 'u@example.com',     'member',   encode(sha256('tok-unconf'::bytea), 'hex'),  'eeeeeeee-0000-0000-0000-000000000001', now() + interval '7 days', null);

-- pin the hashing algorithm (SHA-256 of "abc" is a published test vector)
select is(
  encode(sha256(convert_to('abc', 'UTF8')), 'hex'),
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  'token hashing matches the published SHA-256 vector');

-- anonymous --------------------------------------------------------------------------------
select tests.act_as_anon();
select throws_ok($$select public.accept_invitation('tok-b')$$, '42501', null, 'anon cannot accept invitations');

-- c tries b's link -------------------------------------------------------------------------
reset role;
select tests.act_as('eeeeeeee-0000-0000-0000-000000000003');

select throws_ok($$select public.accept_invitation('tok-b')$$, 'P0001', 'invitation_email_mismatch', 'a different email cannot use the link');
select throws_ok($$select public.accept_invitation('tok-expired')$$, 'P0001', 'invitation_expired', 'an expired invitation is rejected');
select throws_ok($$select public.accept_invitation('tok-revoked')$$, 'P0001', 'invitation_revoked', 'a revoked invitation is rejected');

reset role;
select results_eq(
  $$select count(*)::int from public.memberships where user_id = 'eeeeeeee-0000-0000-0000-000000000003'$$,
  $$values (0)$$, 'no membership was created for c');

-- b accepts --------------------------------------------------------------------------------
select tests.act_as('eeeeeeee-0000-0000-0000-000000000002');

select throws_ok($$select public.accept_invitation('not-a-real-token')$$, 'P0001', 'invitation_not_found', 'an unknown token is rejected');
select results_eq($$select role::text from public.accept_invitation('tok-b')$$, $$values ('approver')$$, 'the invitee joins with the invited role');

reset role;
select results_eq(
  $$select accepted_at is not null and accepted_by = 'eeeeeeee-0000-0000-0000-000000000002' from public.invitations where email = 'b@example.com'$$,
  $$values (true)$$, 'the invitation is marked used by b');

select tests.act_as('eeeeeeee-0000-0000-0000-000000000002');
select throws_ok($$select public.accept_invitation('tok-b')$$, 'P0001', 'invitation_used', 'a used invitation cannot be reused');

reset role;
insert into public.invitations (org_id, email, role, token_hash, invited_by) values
  ('44444444-0000-0000-0000-000000000001', 'b@example.com', 'admin', encode(sha256('tok-b2'::bytea), 'hex'), 'eeeeeeee-0000-0000-0000-000000000001');
select tests.act_as('eeeeeeee-0000-0000-0000-000000000002');
select throws_ok($$select public.accept_invitation('tok-b2')$$, 'P0001', 'already_member', 'an existing member cannot accept another invitation');

-- email comparison is case-insensitive and requires a confirmed email ----------------------
reset role;
select tests.act_as('eeeeeeee-0000-0000-0000-000000000005');
select results_eq($$select role::text from public.accept_invitation('tok-mixed')$$, $$values ('member')$$, 'email matching ignores case');

reset role;
select tests.act_as('eeeeeeee-0000-0000-0000-000000000004');
select throws_ok($$select public.accept_invitation('tok-unconf')$$, 'P0001', 'invitation_email_mismatch', 'an unconfirmed email cannot accept');

select * from finish();
rollback;
