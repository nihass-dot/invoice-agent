-- Structure checks: RLS on, nothing exposed to anon, least-privilege grants, expected policies.
begin;
select plan(24);

-- RLS is enabled on every tenant table
select ok((select relrowsecurity from pg_class where oid = 'public.organizations'::regclass), 'RLS enabled on organizations');
select ok((select relrowsecurity from pg_class where oid = 'public.memberships'::regclass), 'RLS enabled on memberships');
select ok((select relrowsecurity from pg_class where oid = 'public.invitations'::regclass), 'RLS enabled on invitations');

-- anon has no table access
select is(has_table_privilege('anon', 'public.organizations', 'select'), false, 'anon cannot select organizations');
select is(has_table_privilege('anon', 'public.memberships', 'select'), false, 'anon cannot select memberships');
select is(has_table_privilege('anon', 'public.invitations', 'select'), false, 'anon cannot select invitations');

-- authenticated gets only what it needs
select is(has_table_privilege('authenticated', 'public.organizations', 'insert'), false, 'authenticated cannot insert organizations directly');
select is(has_table_privilege('authenticated', 'public.organizations', 'delete'), false, 'authenticated cannot delete organizations');
select is(has_table_privilege('authenticated', 'public.memberships', 'insert'), false, 'authenticated cannot insert memberships directly');
select is(has_column_privilege('authenticated', 'public.invitations', 'token_hash', 'select'), false, 'token_hash is not selectable');
select is(has_column_privilege('authenticated', 'public.invitations', 'expires_at', 'insert'), false, 'clients cannot choose expires_at');
select is(has_column_privilege('authenticated', 'public.organizations', 'slug', 'update'), false, 'slug cannot be changed by clients');
select is(has_column_privilege('authenticated', 'public.memberships', 'user_id', 'update'), false, 'membership user_id cannot be changed');

-- RPC and helper execute rights
select is(has_function_privilege('anon', 'public.create_organization(text)', 'execute'), false, 'anon cannot create organizations');
select is(has_function_privilege('anon', 'public.accept_invitation(text)', 'execute'), false, 'anon cannot accept invitations');
select is(has_function_privilege('authenticated', 'public.create_organization(text)', 'execute'), true, 'authenticated can create organizations');
select is(has_function_privilege('authenticated', 'public.accept_invitation(text)', 'execute'), true, 'authenticated can accept invitations');
select is(has_function_privilege('anon', 'public.is_org_member(uuid)', 'execute'), false, 'anon cannot call is_org_member');

-- Exactly the intended policies exist (no insert/delete policy on organizations, none for anon)
select policies_are('public', 'organizations', array['organizations_select', 'organizations_update'], 'organizations policies');
select policies_are('public', 'memberships', array['memberships_select', 'memberships_update', 'memberships_delete'], 'memberships policies');
select policies_are('public', 'invitations', array['invitations_select', 'invitations_insert', 'invitations_revoke'], 'invitations policies');

select has_trigger('public', 'memberships', 'memberships_ensure_one_owner', 'last-owner trigger exists');
select is(has_function_privilege('anon', 'public.org_role_of(uuid)', 'execute'), false, 'anon cannot call org_role_of');
select is(has_function_privilege('anon', 'public.has_org_role(uuid, public.org_role[])', 'execute'), false, 'anon cannot call has_org_role');

select * from finish();
rollback;
