-- Test helpers for pgTAP policy tests (local test database only; never part of a migration).
-- This file runs first (alphabetical order) and its objects persist for the other test files.

create extension if not exists pgtap with schema extensions;
create schema if not exists tests;

-- Creates an auth user with a fixed id. Pass confirmed=false for an unverified email.
create or replace function tests.create_user(uid uuid, user_email text, confirmed boolean default true)
returns uuid
language sql
as $$
  insert into auth.users (id, email, email_confirmed_at, aud, role)
  values (uid, user_email, case when confirmed then now() end, 'authenticated', 'authenticated')
  returning id;
$$;

-- Make the rest of the transaction run as this signed-in user. Call `reset role;` to return to postgres.
create or replace function tests.act_as(uid uuid)
returns void
language plpgsql
as $$
begin
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text,
    true
  );
  perform set_config('role', 'authenticated', true);
end;
$$;

create or replace function tests.act_as_anon()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform set_config('role', 'anon', true);
end;
$$;

begin;
select plan(1);
select ok(true, 'test helpers installed');
select * from finish();
rollback;
