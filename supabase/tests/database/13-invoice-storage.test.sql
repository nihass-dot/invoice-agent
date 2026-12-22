-- Spec 002 T1: the private `invoices` bucket and its policies on storage.objects.
-- A file can be stored only for a pending invoice row the database already approved, so nobody can
-- fill storage with files that have no invoice.
begin;
select plan(37);

-- Supabase blocks plain SQL deletes on its storage tables so nobody orphans files by accident. The Storage
-- API sets this switch itself; the tests set it (for this transaction only) so the delete POLICIES can be tested.
set local storage.allow_delete_query to 'true';

select tests.create_user('d2d2d2d2-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('d2d2d2d2-0000-0000-0000-000000000002', 'admin@example.com');
select tests.create_user('d2d2d2d2-0000-0000-0000-000000000003', 'member@example.com');
select tests.create_user('d2d2d2d2-0000-0000-0000-000000000004', 'member2@example.com');
select tests.create_user('d2d2d2d2-0000-0000-0000-000000000005', 'stranger@example.com');
select tests.create_user('d2d2d2d2-0000-0000-0000-000000000006', 'leaver@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('e2e2e2e2-0000-0000-0000-000000000001', 'Org X', 'org-x', 'd2d2d2d2-0000-0000-0000-000000000001'),
  ('e2e2e2e2-0000-0000-0000-000000000002', 'Org Y', 'org-y', 'd2d2d2d2-0000-0000-0000-000000000005');
insert into public.memberships (org_id, user_id, role) values
  ('e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000001', 'owner'),
  ('e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000002', 'admin'),
  ('e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000003', 'member'),
  ('e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000004', 'member'),
  ('e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000006', 'member'),
  ('e2e2e2e2-0000-0000-0000-000000000002', 'd2d2d2d2-0000-0000-0000-000000000005', 'owner');

-- p1: pending upload of member 3; p2: pending upload of member 4; p3: pending upload of the leaver;
-- u1 and u2: finished invoices.
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at) values
  ('c2c2c2c2-0000-0000-0000-000000000001', 'e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000003', 'p1.pdf', 'application/pdf', 10, repeat('1', 64), 'uploading', null),
  ('c2c2c2c2-0000-0000-0000-000000000002', 'e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000004', 'p2.pdf', 'application/pdf', 10, repeat('2', 64), 'uploading', null),
  ('c2c2c2c2-0000-0000-0000-000000000003', 'e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000006', 'p3.pdf', 'application/pdf', 10, repeat('3', 64), 'uploading', null),
  ('c2c2c2c2-0000-0000-0000-0000000000a1', 'e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000003', 'u1.pdf', 'application/pdf', 10, repeat('a', 64), 'uploaded', now()),
  ('c2c2c2c2-0000-0000-0000-0000000000a2', 'e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000003', 'u2.pdf', 'application/pdf', 10, repeat('b', 64), 'uploaded', now());
insert into storage.objects (bucket_id, name, metadata) values
  ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-0000000000a1', '{"size": 10}'),
  ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-0000000000a2', '{"size": 10}');

-- Runs a data-changing statement as the current role and returns how many rows it changed.
-- (Row level security hides rows from update and delete instead of raising an error.)
create function pg_temp.affected(q text) returns integer language plpgsql as $$
declare n integer;
begin
  execute q;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- the bucket ---------------------------------------------------------------------------------------
select is((select public from storage.buckets where id = 'invoices'), false, 'the invoices bucket is private');
select is((select file_size_limit from storage.buckets where id = 'invoices'), 4194304::bigint, 'the bucket itself refuses files over 4 MiB');
select results_eq(
  $$select unnest(allowed_mime_types) as t from storage.buckets where id = 'invoices' order by 1$$,
  $$values ('application/pdf'), ('image/jpeg'), ('image/png')$$,
  'the bucket itself accepts only PDF, PNG and JPEG');
select policies_are('storage', 'objects',
  array['invoices_objects_select', 'invoices_objects_insert', 'invoices_objects_delete'],
  'exactly three policies on storage.objects, and none that allow updates');
select is(
  (select bool_or(has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.invoice_path_org(text)', 'public.can_upload_invoice_object(text)', 'public.can_delete_invoice_object(text)', 'public.can_read_invoice_object(text)']) f),
  false, 'anon cannot execute the policy helper functions');

-- anonymous: nothing -------------------------------------------------------------------------------
select tests.act_as_anon();
select is((select count(*)::int from storage.objects where bucket_id = 'invoices'), 0, 'anon sees no invoice files');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-000000000001')$$,
  '42501', null, 'anon cannot store a file');
reset role;

-- insert: only for the uploader's own pending invoice -------------------------------------------------
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000003');
select lives_ok(
  $$insert into storage.objects (bucket_id, name, metadata) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-000000000001', '{"size": 10}')$$,
  'the uploader can store the file of their own pending invoice');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-000000000002')$$,
  '42501', null, 'cannot store a file for someone else''s pending invoice');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-0000000000a1')$$,
  '42501', null, 'cannot store (or replace) the file of a finished invoice');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-0000000000ee')$$,
  '42501', null, 'cannot store a file that has no invoice row');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000002/c2c2c2c2-0000-0000-0000-000000000001')$$,
  '42501', null, 'the organization in the path must be the invoice''s organization');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'loose-file.pdf')$$,
  '42501', null, 'a path that is not organization/invoice is refused');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-000000000001/extra')$$,
  '42501', null, 'a path with an extra folder is refused');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'E2E2E2E2-0000-0000-0000-000000000001/C2C2C2C2-0000-0000-0000-000000000001')$$,
  '42501', null, 'only the canonical lowercase path is accepted');
reset role;

select tests.act_as('d2d2d2d2-0000-0000-0000-000000000005');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-000000000002')$$,
  '42501', null, 'a member of another organization cannot store a file in this one');
reset role;

delete from public.memberships
 where org_id = 'e2e2e2e2-0000-0000-0000-000000000001' and user_id = 'd2d2d2d2-0000-0000-0000-000000000006';
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000006');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-000000000003')$$,
  '42501', null, 'a member who has been removed cannot finish storing their file');
reset role;

-- select: members of the organization only ------------------------------------------------------------
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000003');
select is((select count(*)::int from storage.objects where bucket_id = 'invoices'), 3,
  'a member sees the files of finished invoices and of their own pending upload');
reset role;
-- ... but not another member's pending upload, which is "never visible to anyone" until it is finished
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000004');
select is((select count(*)::int from storage.objects where bucket_id = 'invoices'), 2,
  'another member sees only the finished invoices'' files, not a pending upload''s');
select is((select count(*)::int from storage.objects where bucket_id = 'invoices' and name like '%000000000001'), 0,
  'and cannot read that pending file directly either');
reset role;
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000002');
select is((select count(*)::int from storage.objects where bucket_id = 'invoices'), 2,
  'even an admin does not see a fresh pending upload''s file');
reset role;
-- a file with no invoice row at all (left behind): only an owner or admin can see it, so they can clean it up
insert into storage.objects (bucket_id, name, metadata) values
  ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-0000000000ff', '{"size": 10}');
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000003');
select is((select count(*)::int from storage.objects where bucket_id = 'invoices' and name like '%0000000000ff'), 0,
  'a plain member cannot see a stray file');
reset role;
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000002');
select is((select count(*)::int from storage.objects where bucket_id = 'invoices' and name like '%0000000000ff'), 1,
  'an admin can see a stray file, so they can remove it');
reset role;
delete from storage.objects where bucket_id = 'invoices' and name like '%0000000000ff';
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000005');
select is((select count(*)::int from storage.objects where bucket_id = 'invoices'), 0,
  'a member of another organization sees none of them');
reset role;

-- update: nobody -----------------------------------------------------------------------------------------
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000001');
select is(
  pg_temp.affected($$update storage.objects set name = name || 'x' where bucket_id = 'invoices'$$),
  0, 'not even an owner can rename or overwrite a stored file');
reset role;

-- delete --------------------------------------------------------------------------------------------------------
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000004');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%000000000001'$$),
  0, 'a member cannot delete another member''s pending file');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%0000000000a1'$$),
  0, 'a member cannot delete a finished invoice''s file');
reset role;

select tests.act_as('d2d2d2d2-0000-0000-0000-000000000005');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices'$$),
  0, 'a member of another organization cannot delete anything here');
reset role;

select tests.act_as('d2d2d2d2-0000-0000-0000-000000000003');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%000000000001'$$),
  1, 'the uploader can delete the file of their own pending invoice (cleanup after a failure)');
reset role;

select tests.act_as('d2d2d2d2-0000-0000-0000-000000000002');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%0000000000a1'$$),
  0, 'an admin cannot delete a finished invoice''s file while its row exists (delete the invoice first)');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%000000000002'$$),
  0, 'an admin cannot delete the file of someone else''s fresh pending upload');
reset role;

-- once the invoice row is gone, or the pending upload is stale, an admin can clean the file up
delete from public.invoices where id = 'c2c2c2c2-0000-0000-0000-0000000000a1';
update public.invoices set created_at = now() - interval '30 minutes' where id = 'c2c2c2c2-0000-0000-0000-000000000002';
insert into storage.objects (bucket_id, name, metadata) values
  ('invoices', 'e2e2e2e2-0000-0000-0000-000000000001/c2c2c2c2-0000-0000-0000-000000000002', '{"size": 10}');
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000002');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%0000000000a1'$$),
  1, 'after the invoice is deleted, an admin can remove its file');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%000000000002'$$),
  1, 'an admin can remove the file of a pending upload that went stale');
reset role;
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000001');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%0000000000a2'$$),
  0, 'an owner cannot delete a finished invoice''s file while its row exists either');
reset role;
delete from public.invoices where id = 'c2c2c2c2-0000-0000-0000-0000000000a2';
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000001');
select is(
  pg_temp.affected($$delete from storage.objects where bucket_id = 'invoices' and name like '%0000000000a2'$$),
  1, 'after the invoice is deleted, an owner can remove its file');
reset role;

-- the bucket cannot be made public or changed by clients ------------------------------------------------
select tests.act_as('d2d2d2d2-0000-0000-0000-000000000001');
select is(
  pg_temp.affected($$update storage.buckets set public = true where id = 'invoices'$$),
  0, 'not even an owner can make the bucket public through the data API');
reset role;
select is((select public from storage.buckets where id = 'invoices'), false, 'the bucket is still private');

select * from finish();
rollback;
