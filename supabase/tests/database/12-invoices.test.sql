-- Spec 002 T1: the invoices table and its four functions (create, finish, abort, delete).
-- Clients can only read uploaded invoices; every change goes through a function that checks the
-- caller, the organization's limits and duplicates.
begin;
select plan(75);

-- Supabase blocks plain SQL deletes on its storage tables; the Storage API sets this itself. Tests set it for this
-- transaction only, to simulate a file being removed through the API.
set local storage.allow_delete_query to 'true';

select tests.create_user('d1d1d1d1-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000002', 'admin@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000003', 'approver@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000004', 'member@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000005', 'member2@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000006', 'stranger@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000007', 'limit-owner@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000008', 'storage-owner@example.com');
select tests.create_user('d1d1d1d1-0000-0000-0000-000000000009', 'leaver@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('e1e1e1e1-0000-0000-0000-000000000001', 'Org X', 'org-x', 'd1d1d1d1-0000-0000-0000-000000000001'),
  ('e1e1e1e1-0000-0000-0000-000000000002', 'Org Y', 'org-y', 'd1d1d1d1-0000-0000-0000-000000000006'),
  ('e1e1e1e1-0000-0000-0000-000000000003', 'Org Limit', 'org-limit', 'd1d1d1d1-0000-0000-0000-000000000007'),
  ('e1e1e1e1-0000-0000-0000-000000000004', 'Org Storage', 'org-storage', 'd1d1d1d1-0000-0000-0000-000000000008');
insert into public.memberships (org_id, user_id, role) values
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000001', 'owner'),
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000002', 'admin'),
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000003', 'approver'),
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000004', 'member'),
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000005', 'member'),
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000009', 'member'),
  ('e1e1e1e1-0000-0000-0000-000000000002', 'd1d1d1d1-0000-0000-0000-000000000006', 'owner'),
  ('e1e1e1e1-0000-0000-0000-000000000003', 'd1d1d1d1-0000-0000-0000-000000000007', 'owner'),
  ('e1e1e1e1-0000-0000-0000-000000000004', 'd1d1d1d1-0000-0000-0000-000000000008', 'owner');

-- Runs a statement and returns the DETAIL of the error it raises (null if none or empty).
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

-- Simulates what the Storage API records when a file is uploaded.
create function pg_temp.put_object(object_name text, size bigint, mime text) returns void language sql as $$
  insert into storage.objects (bucket_id, name, metadata)
  values ('invoices', object_name, jsonb_build_object('size', size, 'mimetype', mime));
$$;

-- Structure and privileges ------------------------------------------------------------------
select enum_has_labels('public', 'invoice_status', array['uploading', 'uploaded', 'processing', 'awaiting_approval', 'approved', 'rejected', 'needs_attention'], 'invoice_status has the expected labels');
select is(
  (select bool_or(has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.create_invoice(uuid, text, text, integer, text)',
                       'public.finish_invoice_upload(uuid)',
                       'public.abort_invoice_upload(uuid)',
                       'public.delete_invoice(uuid)']) f),
  false, 'anon cannot execute any invoice function');
select is(
  (select bool_and(has_function_privilege('authenticated', f, 'execute'))
     from unnest(array['public.create_invoice(uuid, text, text, integer, text)',
                       'public.finish_invoice_upload(uuid)',
                       'public.abort_invoice_upload(uuid)',
                       'public.delete_invoice(uuid)']) f),
  true, 'authenticated can execute every invoice function');
select is(has_table_privilege('authenticated', 'public.invoices', 'select'), true, 'authenticated can select invoices');
select is(
  has_table_privilege('authenticated', 'public.invoices', 'insert')
    or has_table_privilege('authenticated', 'public.invoices', 'update')
    or has_table_privilege('authenticated', 'public.invoices', 'delete'),
  false, 'authenticated cannot insert, update or delete invoices directly');
select is(
  (select count(*)::int from information_schema.table_privileges
    where table_schema = 'public' and table_name = 'invoices' and grantee = 'anon'),
  0, 'anon has no privilege on invoices');

-- create_invoice: who may call it and what it accepts ----------------------------------------
select tests.act_as_anon();
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'a.pdf', 'application/pdf', 1000, repeat('a', 64))$$,
  '42501', null, 'anon cannot create an invoice');
reset role;

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000006');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'a.pdf', 'application/pdf', 1000, repeat('a', 64))$$,
  '42501', 'forbidden', 'a non-member cannot create an invoice in another organization');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-0000000000ff', 'a.pdf', 'application/pdf', 1000, repeat('a', 64))$$,
  '42501', 'forbidden', 'an unknown organization looks the same');
reset role;

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', '', 'application/pdf', 1000, repeat('a', 64))$$,
  'P0001', 'invalid_file', 'an empty file name is refused');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', repeat('n', 201), 'application/pdf', 1000, repeat('a', 64))$$,
  'P0001', 'invalid_file', 'a file name over 200 characters is refused');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'a.gif', 'image/gif', 1000, repeat('a', 64))$$,
  'P0001', 'invalid_file', 'a content type outside PDF, PNG and JPEG is refused');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'a.pdf', 'application/pdf', 0, repeat('a', 64))$$,
  'P0001', 'invalid_file', 'a size of zero is refused');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'a.pdf', 'application/pdf', 4194305, repeat('a', 64))$$,
  'P0001', 'invalid_file', 'a size over 4 MiB is refused');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'a.pdf', 'application/pdf', 1000, repeat('A', 64))$$,
  'P0001', 'invalid_file', 'a hash that is not 64 lowercase hex characters is refused');

-- a member creates a pending invoice
select results_eq(
  $$select storage_path = 'e1e1e1e1-0000-0000-0000-000000000001/' || invoice_id::text
    from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'march.pdf', 'application/pdf', 1000, repeat('a', 64))$$,
  $$values (true)$$, 'creates a pending invoice and returns its storage path (organization id / invoice id)');
select is_empty($$select 1 from public.invoices where org_id = 'e1e1e1e1-0000-0000-0000-000000000001'$$, 'a pending invoice is invisible, even to its own uploader');
reset role;

select results_eq(
  $$select status::text, uploaded_by, file_name, content_type, size_bytes, uploaded_at is null
    from public.invoices where org_id = 'e1e1e1e1-0000-0000-0000-000000000001' and content_sha256 = repeat('a', 64)$$,
  $$values ('uploading', 'd1d1d1d1-0000-0000-0000-000000000004'::uuid, 'march.pdf', 'application/pdf', 1000, true)$$,
  'the row records who uploaded what and is not yet uploaded');
select set_config('t.pending_a', (select id::text from public.invoices where org_id = 'e1e1e1e1-0000-0000-0000-000000000001' and content_sha256 = repeat('a', 64)), false);

-- duplicates -----------------------------------------------------------------------------------
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'copy.pdf', 'application/pdf', 1000, repeat('a', 64))$$,
  'P0001', 'duplicate_invoice', 'the same file already being uploaded is a duplicate');
select is(
  pg_temp.detail_of($$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'copy.pdf', 'application/pdf', 1000, repeat('a', 64))$$),
  null, 'there is no invoice to point at while the first upload is still in progress');
reset role;

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000006');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000002', 'same-bytes.pdf', 'application/pdf', 1000, repeat('a', 64))$$,
  'another organization may upload the same file, and learns nothing about the first');
reset role;

select throws_ok(
  $$insert into public.invoices (org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256)
    values ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000004', 'x.pdf', 'application/pdf', 1, repeat('a', 64))$$,
  '23505', null, 'the unique index backs the check up: no two rows with one hash in an organization');

-- finish_invoice_upload ------------------------------------------------------------------------
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select throws_ok(
  $$select public.finish_invoice_upload(current_setting('t.pending_a')::uuid)$$,
  'P0001', 'not_found', 'only the uploader can finish an upload');
reset role;

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select throws_ok(
  $$select public.finish_invoice_upload(current_setting('t.pending_a')::uuid)$$,
  'P0001', 'upload_missing', 'cannot finish before the file is in storage');
reset role;

select pg_temp.put_object('e1e1e1e1-0000-0000-0000-000000000001/' || current_setting('t.pending_a'), 999, 'application/pdf');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select throws_ok(
  $$select public.finish_invoice_upload(current_setting('t.pending_a')::uuid)$$,
  'P0001', 'size_mismatch', 'the stored file must have the size that was announced');
reset role;

update storage.objects set metadata = jsonb_build_object('size', 1000, 'mimetype', 'image/png')
 where bucket_id = 'invoices' and name = 'e1e1e1e1-0000-0000-0000-000000000001/' || current_setting('t.pending_a');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select throws_ok(
  $$select public.finish_invoice_upload(current_setting('t.pending_a')::uuid)$$,
  'P0001', 'type_mismatch', 'the stored file must have the type that was announced');
reset role;

update storage.objects set metadata = jsonb_build_object('size', 1000, 'mimetype', 'application/pdf')
 where bucket_id = 'invoices' and name = 'e1e1e1e1-0000-0000-0000-000000000001/' || current_setting('t.pending_a');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select lives_ok(
  $$select public.finish_invoice_upload(current_setting('t.pending_a')::uuid)$$,
  'finishing with a matching file succeeds');
select throws_ok(
  $$select public.finish_invoice_upload(current_setting('t.pending_a')::uuid)$$,
  'P0001', 'not_found', 'an upload cannot be finished twice');
reset role;
select results_eq(
  $$select r.status::text, o.kind, o.delivered_at is null from public.approval_runs r join public.workflow_outbox o on o.run_id = r.id
     where r.invoice_id = current_setting('t.pending_a')::uuid$$,
  $$values ('pending_start', 'start_run', true)$$, 'finishing starts exactly one approval run, which waits for the engine');
select results_eq(
  $$select event, actor_type::text, actor_id from public.audit_log where invoice_id = current_setting('t.pending_a')::uuid$$,
  $$values ('run_queued', 'user', 'd1d1d1d1-0000-0000-0000-000000000004'::uuid)$$, 'the timeline says who uploaded it');

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select results_eq(
  $$select file_name, status::text, uploaded_by, uploaded_at is not null from public.invoices$$,
  $$values ('march.pdf', 'processing', 'd1d1d1d1-0000-0000-0000-000000000004'::uuid, true)$$,
  'once finished, every member of the organization sees the invoice');
select is(
  pg_temp.detail_of($$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'copy.pdf', 'application/pdf', 1000, repeat('a', 64))$$),
  current_setting('t.pending_a'),
  'a duplicate of an uploaded invoice points at it');
reset role;

-- a member removed during the upload cannot finish it
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000009');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'leaver.pdf', 'application/pdf', 500, repeat('c', 64))$$,
  'a member starts an upload');
reset role;
select set_config('t.pending_c', (select id::text from public.invoices where content_sha256 = repeat('c', 64)), false);
select pg_temp.put_object('e1e1e1e1-0000-0000-0000-000000000001/' || current_setting('t.pending_c'), 500, 'application/pdf');
delete from public.memberships
 where org_id = 'e1e1e1e1-0000-0000-0000-000000000001' and user_id = 'd1d1d1d1-0000-0000-0000-000000000009';
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000009');
select throws_ok(
  $$select public.finish_invoice_upload(current_setting('t.pending_c')::uuid)$$,
  '42501', 'forbidden', 'a member removed during the upload cannot finish it');
reset role;
select is((select count(*)::int from public.approval_runs where invoice_id = current_setting('t.pending_c')::uuid), 0, 'an upload that is refused starts nothing');

-- an abandoned upload does not block the same file for ever, but only once its file is gone
update public.invoices set created_at = now() - interval '11 minutes' where content_sha256 = repeat('c', 64);
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'retry.pdf', 'application/pdf', 500, repeat('c', 64))$$,
  'P0001', 'duplicate_invoice', 'a stale upload that still has its file stored is NOT reclaimed (the file counts)');
reset role;
delete from storage.objects where bucket_id = 'invoices' and name = 'e1e1e1e1-0000-0000-0000-000000000001/' || current_setting('t.pending_c');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'retry.pdf', 'application/pdf', 500, repeat('c', 64))$$,
  'an upload abandoned more than 10 minutes ago, with no file stored, is replaced by a new attempt');
reset role;
select results_eq(
  $$select count(*)::int, min(uploaded_by::text) from public.invoices where content_sha256 = repeat('c', 64)$$,
  $$values (1, 'd1d1d1d1-0000-0000-0000-000000000005')$$, 'only the new attempt remains');

-- any member's stale, file-less pending rows are reclaimed, whatever their hash
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, created_at) values
  ('b1b1b1b1-0000-0000-0000-0000000000c1', 'e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000004', 'stale.pdf', 'application/pdf', 10, repeat('5', 64), 'uploading', now() - interval '30 minutes'),
  ('b1b1b1b1-0000-0000-0000-0000000000c2', 'e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000004', 'stale-with-file.pdf', 'application/pdf', 10, repeat('6', 64), 'uploading', now() - interval '30 minutes');
select pg_temp.put_object('e1e1e1e1-0000-0000-0000-000000000001/b1b1b1b1-0000-0000-0000-0000000000c2', 10, 'application/pdf');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'other.pdf', 'application/pdf', 10, repeat('4', 64))$$,
  'any later upload reclaims stale pending rows of the organization');
reset role;
select is((select count(*)::int from public.invoices where id = 'b1b1b1b1-0000-0000-0000-0000000000c1'), 0, 'a stale pending row without a file is reclaimed');
select is((select count(*)::int from public.invoices where id = 'b1b1b1b1-0000-0000-0000-0000000000c2'), 1, 'a stale pending row with a file stored is kept');
delete from public.invoices where id = 'b1b1b1b1-0000-0000-0000-0000000000c2';
delete from public.invoices where content_sha256 = repeat('4', 64);

-- a member cannot hold more than 5 pending uploads at once
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select lives_ok(
  $$select count(*) from generate_series(1, 4) i,
      lateral public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'p' || i || '.pdf', 'application/pdf', 10, encode(sha256(convert_to('pending-' || i, 'UTF8')), 'hex'))$$,
  'a member can have several uploads in progress (member 5 already has one pending)');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'p6.pdf', 'application/pdf', 10, repeat('d', 64))$$,
  'P0001', 'too_many_pending', 'a sixth pending upload is refused, so one member cannot use up the organization''s quota');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'p6.pdf', 'application/pdf', 10, repeat('d', 64))$$,
  'the cap is per member: someone else can still upload');
reset role;
delete from public.invoices where status = 'uploading' and org_id = 'e1e1e1e1-0000-0000-0000-000000000001';

-- abort_invoice_upload ---------------------------------------------------------------------------
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'oops.pdf', 'application/pdf', 700, repeat('f', 64))$$,
  'a member starts an upload to abort');
reset role;
select set_config('t.pending_f', (select id::text from public.invoices where content_sha256 = repeat('f', 64)), false);

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000005');
select lives_ok($$select public.abort_invoice_upload(current_setting('t.pending_f')::uuid)$$, 'abort by someone else is quietly ignored');
reset role;
select is((select count(*)::int from public.invoices where content_sha256 = repeat('f', 64)), 1, 'and removes nothing');

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select lives_ok($$select public.abort_invoice_upload(current_setting('t.pending_f')::uuid)$$, 'the uploader aborts their own pending upload');
select lives_ok($$select public.abort_invoice_upload(current_setting('t.pending_a')::uuid)$$, 'aborting an uploaded invoice is a no-op');
reset role;
select is((select count(*)::int from public.invoices where content_sha256 = repeat('f', 64)), 0, 'the pending row is gone');
select is((select count(*)::int from public.invoices where content_sha256 = repeat('a', 64) and org_id = 'e1e1e1e1-0000-0000-0000-000000000001'),
  1, 'an uploaded invoice cannot be aborted away');

-- the file must be removed before the upload is aborted, or the row (which counts towards the limits) would
-- disappear while the file keeps taking space
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'stored.pdf', 'application/pdf', 800, repeat('7', 64))$$,
  'a member starts an upload and stores its file');
reset role;
select set_config('t.pending_g', (select id::text from public.invoices where content_sha256 = repeat('7', 64)), false);
select pg_temp.put_object('e1e1e1e1-0000-0000-0000-000000000001/' || current_setting('t.pending_g'), 800, 'application/pdf');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select throws_ok(
  $$select public.abort_invoice_upload(current_setting('t.pending_g')::uuid)$$,
  'P0001', 'delete_file_first', 'cannot abort while the file is still stored');
reset role;
select is((select count(*)::int from public.invoices where content_sha256 = repeat('7', 64)), 1, 'the row survives, so the file stays counted');
delete from storage.objects where bucket_id = 'invoices' and name = 'e1e1e1e1-0000-0000-0000-000000000001/' || current_setting('t.pending_g');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select lives_ok($$select public.abort_invoice_upload(current_setting('t.pending_g')::uuid)$$, 'once the file is removed the upload can be aborted');
reset role;
select is((select count(*)::int from public.invoices where content_sha256 = repeat('7', 64)), 0, 'and the row is gone');

-- limits: at most 200 invoices and 200 MiB per organization --------------------------------------------
insert into public.invoices (org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
select 'e1e1e1e1-0000-0000-0000-000000000003', 'd1d1d1d1-0000-0000-0000-000000000007', 'f' || i || '.pdf', 'application/pdf', 1,
       encode(sha256(convert_to('limit-' || i, 'UTF8')), 'hex'), 'uploaded', now()
from generate_series(1, 200) i;

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000007');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000003', 'n.pdf', 'application/pdf', 1, repeat('1', 64))$$,
  'P0001', 'invoice_limit', 'the 201st invoice is refused');
reset role;
delete from public.invoices where org_id = 'e1e1e1e1-0000-0000-0000-000000000003'
  and content_sha256 = encode(sha256(convert_to('limit-1', 'UTF8')), 'hex');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000007');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000003', 'n.pdf', 'application/pdf', 1, repeat('1', 64))$$,
  'deleting one frees a slot');
reset role;

insert into public.invoices (org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
select 'e1e1e1e1-0000-0000-0000-000000000004', 'd1d1d1d1-0000-0000-0000-000000000008', 's' || i || '.pdf', 'application/pdf', 4194304,
       encode(sha256(convert_to('storage-' || i, 'UTF8')), 'hex'), 'uploaded', now()
from generate_series(1, 49) i;

select tests.act_as('d1d1d1d1-0000-0000-0000-000000000008');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000004', 'last.pdf', 'application/pdf', 4194304, repeat('2', 64))$$,
  'a file that brings the organization to exactly 200 MiB is accepted');
select throws_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000004', 'one-more.pdf', 'application/pdf', 1, repeat('3', 64))$$,
  'P0001', 'storage_limit', 'one more byte is refused, and pending uploads count too');
reset role;

-- delete_invoice ---------------------------------------------------------------------------------------
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at) values
  ('b1b1b1b1-0000-0000-0000-000000000001', 'e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000004', 'one.pdf', 'application/pdf', 10, repeat('e', 64), 'uploaded', now()),
  ('b1b1b1b1-0000-0000-0000-000000000002', 'e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000004', 'two.pdf', 'application/pdf', 10, repeat('9', 64), 'uploaded', now());
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status) values
  ('b1b1b1b1-0000-0000-0000-000000000004', 'e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000004', 'pending.pdf', 'application/pdf', 10, repeat('8', 64), 'uploading');

select tests.act_as_anon();
select throws_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-000000000001')$$, '42501', null, 'anon cannot delete');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select throws_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-000000000001')$$, '42501', 'forbidden', 'a member cannot delete, even their own upload');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000003');
select throws_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-000000000001')$$, '42501', 'forbidden', 'an approver cannot delete');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000006');
select throws_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-000000000001')$$, 'P0001', 'not_found', 'a non-member gets not_found');
select throws_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-0000000000ff')$$, 'P0001', 'not_found', 'an unknown id looks the same');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000001');
select throws_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-000000000004')$$, 'P0001', 'not_found', 'a pending upload cannot be deleted by an owner (it is not an invoice yet)');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000002');
select lives_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-000000000001')$$, 'an admin can delete an uploaded invoice');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000001');
select lives_ok($$select public.delete_invoice('b1b1b1b1-0000-0000-0000-000000000002')$$, 'an owner can delete an uploaded invoice');
reset role;
select is((select count(*)::int from public.invoices where id in ('b1b1b1b1-0000-0000-0000-000000000001', 'b1b1b1b1-0000-0000-0000-000000000002')),
  0, 'both rows are gone');
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000004');
select lives_ok(
  $$select * from public.create_invoice('e1e1e1e1-0000-0000-0000-000000000001', 'again.pdf', 'application/pdf', 10, repeat('e', 64))$$,
  'a deleted invoice''s file can be uploaded again');
reset role;

-- isolation and direct writes -----------------------------------------------------------------------------
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000006');
select is_empty($$select 1 from public.invoices where org_id = 'e1e1e1e1-0000-0000-0000-000000000001'$$,
  'a member of another organization sees none of this organization''s invoices');
select throws_ok(
  $$insert into public.invoices (org_id, file_name, content_type, size_bytes, content_sha256)
    values ('e1e1e1e1-0000-0000-0000-000000000002', 'x.pdf', 'application/pdf', 1, repeat('7', 64))$$,
  '42501', null, 'clients cannot insert invoices directly');
select throws_ok($$update public.invoices set file_name = 'hacked'$$, '42501', null, 'clients cannot update invoices directly');
select throws_ok($$delete from public.invoices$$, '42501', null, 'clients cannot delete invoices directly');
reset role;
select tests.act_as('d1d1d1d1-0000-0000-0000-000000000001');
select is((select count(*)::int from public.invoices), 1, 'an owner sees the uploaded invoices of their own organization only');
reset role;

select * from finish();
rollback;
