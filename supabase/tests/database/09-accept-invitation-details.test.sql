-- Spec 001 edge cases: a wrong-email error names only the invited email's domain, and a person who
-- is already in the organization is told which one, so the app can send them there.
begin;
select plan(6);

select tests.create_user('99999999-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('99999999-0000-0000-0000-000000000002', 'invitee@corp-example.org');
select tests.create_user('99999999-0000-0000-0000-000000000003', 'other@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('55555555-0000-0000-0000-000000000001', 'Org X', 'org-x', '99999999-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('55555555-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000001', 'owner'),
  ('55555555-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000002', 'member');
insert into public.invitations (org_id, email, role, token_hash, invited_by) values
  ('55555555-0000-0000-0000-000000000001', 'invitee@corp-example.org', 'admin', encode(sha256('tok-again'::bytea), 'hex'), '99999999-0000-0000-0000-000000000001'),
  ('55555555-0000-0000-0000-000000000001', 'someone@corp-example.org', 'member', encode(sha256('tok-other'::bytea), 'hex'), '99999999-0000-0000-0000-000000000001');

-- Runs a statement and returns the DETAIL of the error it raises (null if it does not fail).
create function pg_temp.detail_of(q text) returns text language plpgsql as $$
declare d text;
begin
  execute q;
  return null;
exception when others then
  get stacked diagnostics d = pg_exception_detail;
  return nullif(d, '');
end;
$$;

select tests.act_as('99999999-0000-0000-0000-000000000003');

select is(
  pg_temp.detail_of($$select public.accept_invitation('tok-other')$$),
  'corp-example.org',
  'a wrong-email error carries only the domain of the invited address');
select throws_ok(
  $$select public.accept_invitation('tok-other')$$, 'P0001', 'invitation_email_mismatch', 'the error code is unchanged');
select is(
  pg_temp.detail_of($$select public.accept_invitation('no-such-token')$$),
  null,
  'an unknown token reveals nothing');
select is(
  pg_temp.detail_of($$select public.accept_invitation('tok-other')$$) like '%@%',
  false,
  'the full invited address is never revealed');

reset role;
select tests.act_as('99999999-0000-0000-0000-000000000002');
select is(
  pg_temp.detail_of($$select public.accept_invitation('tok-again')$$),
  'org-x',
  'a person already in the organization gets its slug back');
select throws_ok(
  $$select public.accept_invitation('tok-again')$$, 'P0001', 'already_member', 'the error code is unchanged for existing members');

select * from finish();
rollback;
