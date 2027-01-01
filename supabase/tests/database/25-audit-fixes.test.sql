-- Fixes of 2027-01-01: invitation limits and sender, late uploads, and the record of setting and member changes.
begin;
select plan(11);

select tests.create_user('25000000-0000-0000-0000-000000000001', 'owner25@example.com');
select tests.create_user('25000000-0000-0000-0000-000000000002', 'admin25@example.com');
select tests.create_user('25000000-0000-0000-0000-000000000003', 'new25@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('25000000-0000-0000-0000-0000000000a1', 'Org 25', 'org-25', '25000000-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('25000000-0000-0000-0000-0000000000a1', '25000000-0000-0000-0000-000000000001', 'owner'),
  ('25000000-0000-0000-0000-0000000000a1', '25000000-0000-0000-0000-000000000002', 'admin');

insert into public.invitations (org_id, email, role, token_hash, invited_by) values
  ('25000000-0000-0000-0000-0000000000a1', 'new25@example.com', 'admin', encode(sha256('tok-25'::bytea), 'hex'), '25000000-0000-0000-0000-000000000002');

select tests.act_as('25000000-0000-0000-0000-000000000001');
delete from public.memberships where user_id = '25000000-0000-0000-0000-000000000002';

select results_eq(
  $$select action from public.org_events where action = 'member_removed' and actor_id = '25000000-0000-0000-0000-000000000001'$$,
  $$values ('member_removed')$$, 'removing a member is recorded with who did it');
select throws_ok($$delete from public.org_events$$, '42501', null, 'the record cannot be removed');

reset role;
select tests.act_as('25000000-0000-0000-0000-000000000003');
select throws_ok($$select public.accept_invitation('tok-25')$$, 'P0001', 'invitation_revoked', 'an invitation from a removed admin no longer works');
reset role;
select is_empty($$select 1 from public.memberships where user_id = '25000000-0000-0000-0000-000000000003'$$, 'and creates no membership');

select tests.act_as('25000000-0000-0000-0000-000000000001');
select lives_ok(
  $$select public.create_invitation('25000000-0000-0000-0000-0000000000a1', 'n' || g || '@example.com', 'member', encode(sha256(convert_to('h' || g, 'UTF8')), 'hex')) from generate_series(1, 49) g$$,
  '50 invitations a day are allowed, the earlier one included');
select throws_ok(
  $$select public.create_invitation('25000000-0000-0000-0000-0000000000a1', 'late@example.com', 'member', repeat('e', 64))$$,
  'P0001', 'invitation_limit', 'the 51st is refused');
select lives_ok($$select public.update_approval_settings('25000000-0000-0000-0000-0000000000a1', true, 1000, 0.9, 'EUR', 48)$$, 'an owner changes the settings');
select results_eq(
  $$select detail ->> 'auto_approve_enabled' from public.org_events where action = 'settings_changed' order by id desc limit 1$$,
  $$values ('true')$$, 'and the change is recorded');

reset role;
select tests.act_as('25000000-0000-0000-0000-000000000003');
select is_empty($$select 1 from public.org_events$$, 'someone outside the organization sees none of it');

reset role;
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, created_at) values
  ('25000000-0000-0000-0000-0000000000b1', '25000000-0000-0000-0000-0000000000a1', '25000000-0000-0000-0000-000000000001', 'f.pdf', 'application/pdf', 10, repeat('f', 64), now() - interval '2 hours');
select throws_ok(
  $$update public.invoices set status = 'uploaded', uploaded_at = now() where id = '25000000-0000-0000-0000-0000000000b1'$$,
  'P0001', 'upload_expired', 'an upload older than an hour cannot be finished');
select lives_ok($$delete from public.organizations where id = '25000000-0000-0000-0000-0000000000a1'$$, 'deleting the organization still takes everything with it');

select * from finish();
rollback;
