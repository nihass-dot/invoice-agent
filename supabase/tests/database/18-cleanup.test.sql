-- Spec 007 T1: the cleanup job's database functions. Only service_role may call them; they list stale uploads and
-- orphaned files older than a grace period, never a finished invoice or its file, and release a pending row only
-- once its file is gone.
begin;
select plan(20);

select tests.create_user('f6f6f6f6-0000-0000-0000-000000000001', 'cleanup-owner@example.com');
insert into public.organizations (id, name, slug, created_by) values
  ('a6a6a6a6-0000-0000-0000-000000000001', 'Org Cleanup', 'org-cleanup-07', 'f6f6f6f6-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('a6a6a6a6-0000-0000-0000-000000000001', 'f6f6f6f6-0000-0000-0000-000000000001', 'owner');

create function pg_temp.iid(n text) returns uuid language sql as $$
  select ('b6b6b6b6-0000-0000-0000-' || lpad(n, 12, '0'))::uuid;
$$;
create function pg_temp.inv(n text, st text, age interval) returns void language sql as $$
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, created_at, uploaded_at)
  values (pg_temp.iid(n), 'a6a6a6a6-0000-0000-0000-000000000001', 'f6f6f6f6-0000-0000-0000-000000000001',
          'cleanup-' || n || '.pdf', 'application/pdf', 10, lpad(n, 64, 'c'), st::public.invoice_status, now() - age,
          case when st = 'uploaded' then now() - age end);
$$;
create function pg_temp.obj(name text, age interval) returns void language sql as $$
  insert into storage.objects (bucket_id, name, metadata, created_at) values ('invoices', name, '{"size": 10}', now() - age);
$$;
create function pg_temp.path(n text) returns text language sql as $$
  select 'a6a6a6a6-0000-0000-0000-000000000001/' || pg_temp.iid(n)::text;
$$;
-- The candidates this test created (other test files may leave their own rows in a shared database).
create function pg_temp.mine(grace interval) returns table (kind text, ref text) language sql as $$
  select c.kind, coalesce(c.invoice_id::text, c.object_name)
    from public.cleanup_candidates(grace) c
   where c.org_id in ('a6a6a6a6-0000-0000-0000-000000000001', 'a6a6a6a6-0000-0000-0000-0000000000dd')
      or c.object_name = 'a6-cleanup-junk.txt';
$$;

select pg_temp.inv('1', 'uploading', interval '2 days');  select pg_temp.obj(pg_temp.path('1'), interval '2 days');  -- stale, file stored
select pg_temp.inv('2', 'uploading', interval '2 days');                                                             -- stale, no file
select pg_temp.inv('3', 'uploading', interval '1 hour');  select pg_temp.obj(pg_temp.path('3'), interval '1 hour');  -- young
select pg_temp.inv('4', 'uploaded', interval '3 days');   select pg_temp.obj(pg_temp.path('4'), interval '3 days');  -- finished
select pg_temp.obj(pg_temp.path('91'), interval '2 days');   -- orphan: its row was deleted
select pg_temp.obj(pg_temp.path('92'), interval '1 hour');   -- young orphan
select pg_temp.obj('a6-cleanup-junk.txt', interval '2 days'); -- stray name
select pg_temp.obj('a6a6a6a6-0000-0000-0000-0000000000dd/' || pg_temp.iid('93')::text, interval '2 days'); -- organization gone

-- Privileges ------------------------------------------------------------------------------------
select is(has_function_privilege('anon', 'public.cleanup_candidates(interval)', 'execute'), false, 'anon cannot list cleanup candidates');
select is(has_function_privilege('authenticated', 'public.cleanup_candidates(interval)', 'execute'), false, 'a signed-in user cannot list cleanup candidates');
select is(has_function_privilege('anon', 'public.cleanup_release_upload(uuid, interval)', 'execute'), false, 'anon cannot release uploads');
select is(has_function_privilege('authenticated', 'public.cleanup_release_upload(uuid, interval)', 'execute'), false, 'a signed-in user cannot release uploads');
select is(has_function_privilege('service_role', 'public.cleanup_candidates(interval)', 'execute'), true, 'service_role can list cleanup candidates');
select is(has_function_privilege('service_role', 'public.cleanup_release_upload(uuid, interval)', 'execute'), true, 'service_role can release uploads');
select tests.act_as('f6f6f6f6-0000-0000-0000-000000000001');
select throws_ok($$select * from public.cleanup_candidates(interval '24 hours')$$, '42501', null, 'an owner calling it is refused by the database');
reset role;

-- Candidates ------------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select throws_ok($$select * from public.cleanup_candidates(interval '-1 hour')$$, 'P0001', 'invalid_grace', 'a negative grace period is refused');
select results_eq(
  $$select kind, ref from pg_temp.mine(interval '24 hours') order by kind, ref$$,
  $$values ('org_deleted_file', 'b6b6b6b6-0000-0000-0000-000000000093'),
           ('orphan_file', 'a6-cleanup-junk.txt'),
           ('orphan_file', 'b6b6b6b6-0000-0000-0000-000000000091'),
           ('stale_upload', 'b6b6b6b6-0000-0000-0000-000000000001'),
           ('stale_upload', 'b6b6b6b6-0000-0000-0000-000000000002')$$,
  'with a 24-hour grace: the two stale uploads, the orphan, the stray name and the deleted organization''s file');
select is((select object_name from public.cleanup_candidates(interval '24 hours') where invoice_id = pg_temp.iid('1') and kind = 'stale_upload'),
  pg_temp.path('1'), 'a stale upload names its stored file');
select is((select object_name from public.cleanup_candidates(interval '24 hours') where invoice_id = pg_temp.iid('2') and kind = 'stale_upload'),
  null, 'a stale upload without a file names none');
select is((select count(*)::int from public.cleanup_candidates(interval '0') where invoice_id = pg_temp.iid('4')), 0,
  'a finished invoice and its file are never candidates, whatever the grace period');
select is((select count(*)::int from pg_temp.mine(interval '24 hours') where ref in (pg_temp.iid('3')::text, pg_temp.iid('92')::text)), 0,
  'an upload and an orphan younger than the grace period are kept');
select is((select count(*)::int from pg_temp.mine(interval '0') where ref in (pg_temp.iid('3')::text, pg_temp.iid('92')::text)), 2,
  'with no grace period they are listed');

-- Releasing a pending row -------------------------------------------------------------------------
select is(public.cleanup_release_upload(pg_temp.iid('3'), interval '24 hours'), false, 'a young pending row is not released');
select is(public.cleanup_release_upload(pg_temp.iid('4'), interval '0'), false, 'a finished invoice is never released');
select is(public.cleanup_release_upload(pg_temp.iid('1'), interval '24 hours'), false, 'a pending row whose file is still stored is not released');
select throws_ok($$select public.cleanup_release_upload(pg_temp.iid('2'), null)$$, 'P0001', 'invalid_grace', 'a missing grace period is refused');
select is(public.cleanup_release_upload(pg_temp.iid('2'), interval '24 hours'), true, 'a stale pending row with no file is released');
reset role;
select is((select count(*)::int from public.invoices where id in (pg_temp.iid('2'), pg_temp.iid('1'), pg_temp.iid('4'))), 2,
  'only that row is gone; the one with a file and the finished invoice remain');

select * from finish();
rollback;
