-- Spec 001 rule 1: the Auth hook refuses tokens for passwords and leaves every other sign-in alone.
begin;
select plan(8);

select is(
  auth_hooks.refuse_passwords('{"authentication_method": "password", "claims": {"sub": "x"}}') #>> '{error,http_code}',
  '403', 'a password sign-in is refused');
select is(
  auth_hooks.refuse_passwords('{"authentication_method": "password", "claims": {"sub": "x"}}') -> 'claims',
  null, 'and gets no claims');
select is(
  auth_hooks.refuse_passwords('{"authentication_method": "token_refresh", "claims": {"sub": "x", "amr": [{"method": "password", "timestamp": 1}]}}') #>> '{error,http_code}',
  '403', 'a session that began with a password is not renewed');
select results_eq(
  $$select auth_hooks.refuse_passwords(e) = e from (values
      ('{"authentication_method": "otp", "claims": {"sub": "x"}}'::jsonb),
      ('{"authentication_method": "token_refresh", "claims": {"sub": "x", "amr": [{"method": "otp", "timestamp": 1}]}}'::jsonb)) t (e)$$,
  $$values (true), (true)$$, 'codes, links and refreshes pass unchanged');

select ok(has_function_privilege('supabase_auth_admin', 'auth_hooks.refuse_passwords(jsonb)', 'execute'), 'Supabase Auth may call it');
select ok(has_schema_privilege('supabase_auth_admin', 'auth_hooks', 'usage'), 'and reach its schema');
select ok(not has_function_privilege('anon', 'auth_hooks.refuse_passwords(jsonb)', 'execute'), 'visitors may not');
select ok(not has_function_privilege('authenticated', 'auth_hooks.refuse_passwords(jsonb)', 'execute'), 'signed-in users may not');

select * from finish();
rollback;
