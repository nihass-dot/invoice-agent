-- Spec 001 rule 1: nobody signs in with a password.
--
-- Supabase Auth has no switch that turns passwords off and keeps email codes, so its API still accepts a sign-up with a
-- password. Somebody could register another person's address that way; if that person then opens the confirmation email,
-- the password works. Auth calls this function before it issues any token (the Custom Access Token hook), and an error
-- here stops the sign-in. A session that began with a password before the hook was on ends at its next refresh. The tables of the auth schema are not touched.
--
-- The hook has to be switched on: supabase/config.jsonc does it locally, docs/dev-setup.md says how on a hosted project.
-- Apply this migration first. With the hook on and the function missing, nobody can sign in at all.

create schema auth_hooks;
comment on schema auth_hooks is 'Functions that only Supabase Auth calls. Not exposed through the API.';

create function auth_hooks.refuse_passwords(event jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when event ->> 'authentication_method' = 'password'
      or coalesce(event #> '{claims,amr}' @> '[{"method": "password"}]', false) then
      jsonb_build_object('error', jsonb_build_object(
        'http_code', 403,
        'message', 'Passwords are not used here. Sign in with the code from your email.'))
    else event
  end;
$$;

revoke all on function auth_hooks.refuse_passwords(jsonb) from public;
grant usage on schema auth_hooks to supabase_auth_admin;
grant execute on function auth_hooks.refuse_passwords(jsonb) to supabase_auth_admin;
