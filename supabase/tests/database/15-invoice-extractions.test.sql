-- Spec 003 T1: invoice_extractions and its four functions (start, record, fail, list).
-- Clients can only read runs; every change goes through a function that checks the caller, the invoice's
-- organization and the limits. Plausibility of the extracted values is the agent's and the app's job (T3, T4): the
-- database stores a flagged result instead of refusing it, and only refuses what is structurally impossible.
begin;
select plan(87);

select tests.create_user('f3f3f3f3-0000-0000-0000-000000000001', 'x-owner@example.com');
select tests.create_user('f3f3f3f3-0000-0000-0000-000000000002', 'x-member@example.com');
select tests.create_user('f3f3f3f3-0000-0000-0000-000000000003', 'x-member2@example.com');
select tests.create_user('f3f3f3f3-0000-0000-0000-000000000004', 'y-owner@example.com');
select tests.create_user('f3f3f3f3-0000-0000-0000-000000000005', 'x-leaver@example.com');
select tests.create_user('f3f3f3f3-0000-0000-0000-000000000006', 'daily-owner@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('a3a3a3a3-0000-0000-0000-000000000001', 'Org X', 'org-x-ext', 'f3f3f3f3-0000-0000-0000-000000000001'),
  ('a3a3a3a3-0000-0000-0000-000000000002', 'Org Y', 'org-y-ext', 'f3f3f3f3-0000-0000-0000-000000000004'),
  ('a3a3a3a3-0000-0000-0000-000000000003', 'Org Daily', 'org-daily-ext', 'f3f3f3f3-0000-0000-0000-000000000006');
insert into public.memberships (org_id, user_id, role) values
  ('a3a3a3a3-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000001', 'owner'),
  ('a3a3a3a3-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000002', 'member'),
  ('a3a3a3a3-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000003', 'member'),
  ('a3a3a3a3-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000005', 'member'),
  ('a3a3a3a3-0000-0000-0000-000000000002', 'f3f3f3f3-0000-0000-0000-000000000004', 'owner'),
  ('a3a3a3a3-0000-0000-0000-000000000003', 'f3f3f3f3-0000-0000-0000-000000000006', 'owner');

-- Fixtures -----------------------------------------------------------------------------------
create function pg_temp.inv(inv_id text, org text, sha_char text, inv_status text default 'uploaded') returns void language sql as $$
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (('b3b3b3b3-0000-0000-0000-' || lpad(inv_id, 12, '0'))::uuid,
          ('a3a3a3a3-0000-0000-0000-' || lpad(org, 12, '0'))::uuid,
          'f3f3f3f3-0000-0000-0000-000000000001', 'invoice-' || inv_id || '.pdf', 'application/pdf', 2048,
          repeat(sha_char, 64), inv_status::public.invoice_status,
          case when inv_status = 'uploaded' then now() end);
$$;
create function pg_temp.iid(inv_id text) returns uuid language sql as $$
  select ('b3b3b3b3-0000-0000-0000-' || lpad(inv_id, 12, '0'))::uuid;
$$;
-- A finished or running run inserted directly (as the table owner), for limit and staleness tests.
create function pg_temp.seed_run(inv_id text, run_status text, code text default null, age interval default interval '1 minute', who text default '2') returns void language sql as $$
  insert into public.invoice_extractions (org_id, invoice_id, requested_by, status, started_at, finished_at, error_code)
  select i.org_id, i.id, ('f3f3f3f3-0000-0000-0000-00000000000' || who)::uuid, run_status::public.extraction_status,
         now() - age, case when run_status = 'running' then null else now() - age + interval '10 seconds' end, code
    from public.invoices i where i.id = pg_temp.iid(inv_id);
$$;
create function pg_temp.err_detail(q text) returns text language plpgsql as $$
declare m text;
begin
  execute q;
  return null;
exception when others then
  get stacked diagnostics m = message_text;
  return m;
end;
$$;
create function pg_temp.record(run uuid, problems text[] default '{}', cur text default 'EUR',
  conf jsonb default '{"vendor_name":0.9,"invoice_number":0.9,"invoice_date":0.9,"due_date":0.8,"currency":0.99,"total_minor":0.95,"tax_minor":0.9}',
  overall numeric default 0.9, vendor text default 'Acme GmbH') returns void language sql as $$
  select public.record_extraction(run, vendor, 'INV-1', date '2026-12-01', date '2026-12-31', cur, 123456, 19706,
    conf, overall, problems, 'fake-model', 'v1', 'fake', 100, 50, 1200, false);
$$;

select pg_temp.inv('1', '1', 'a');   -- X
select pg_temp.inv('2', '1', 'b');   -- X
select pg_temp.inv('3', '1', 'c');   -- X
select pg_temp.inv('4', '1', 'd');   -- X
select pg_temp.inv('5', '1', 'e');   -- X: the pending upload
update public.invoices set status = 'uploading', uploaded_at = null where id = pg_temp.iid('5');
select pg_temp.inv('6', '1', 'f');   -- X: three counted runs already
select pg_temp.inv('7', '1', '0');   -- X: two counted runs and many provider failures
select pg_temp.inv('8', '1', '1');   -- X: a stale running run
select pg_temp.inv('9', '1', '2');   -- X: a stale running run, seen through list_extractions
select pg_temp.inv('10', '1', '3');  -- X: deleted later, its runs go with it
select pg_temp.inv('11', '1', '4');  -- X: for the leaver
select pg_temp.inv('12', '1', '5');  -- X: a stale running run that start_extraction itself must release
select pg_temp.inv('13', '1', '6');  -- X: a run 4 minutes old is still in progress
select pg_temp.inv('14', '1', '7');  -- X: a run 5 minutes 1 second old is over
select pg_temp.inv('15', '1', '8');  -- X: the owner starts here with stale runs elsewhere
select pg_temp.inv('21', '2', 'b');  -- Y
select pg_temp.inv('20', '2', 'a');  -- Y
select pg_temp.inv('30', '3', 'a');  -- Daily
select pg_temp.inv('31', '3', 'b');  -- Daily

-- Structure and privileges ----------------------------------------------------------------------
select enum_has_labels('public', 'extraction_status', array['running', 'succeeded', 'needs_review', 'failed'], 'extraction_status has the expected labels');
select is(
  (select bool_or(has_function_privilege('anon', f, 'execute')) from unnest(array[
     'public.start_extraction(uuid)',
     'public.fail_extraction(uuid, text, text)',
     'public.list_extractions(uuid)',
     'public.valid_extraction_confidence(jsonb)']) f),
  false, 'anon cannot execute any extraction function');
select is(
  (select bool_and(has_function_privilege('authenticated', f, 'execute')) from unnest(array[
     'public.start_extraction(uuid)',
     'public.fail_extraction(uuid, text, text)',
     'public.list_extractions(uuid)']) f),
  true, 'authenticated can execute start, fail and list');
select is(has_table_privilege('authenticated', 'public.invoice_extractions', 'select'), true, 'authenticated can select runs');
select is(
  has_table_privilege('authenticated', 'public.invoice_extractions', 'insert')
    or has_table_privilege('authenticated', 'public.invoice_extractions', 'update')
    or has_table_privilege('authenticated', 'public.invoice_extractions', 'delete'),
  false, 'authenticated cannot insert, update or delete runs directly');
select is(
  (select count(*)::int from information_schema.table_privileges
    where table_schema = 'public' and table_name = 'invoice_extractions' and grantee = 'anon'),
  0, 'anon has no privilege on runs');

-- Table rules (as the table owner, so only the constraints are being tested) -----------------------
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, vendor_name)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'running', 'Acme')$$,
  '23514', null, 'a running run cannot carry a result');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, finished_at)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'running', now())$$,
  '23514', null, 'a running run has no finish time');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, finished_at)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'failed', now())$$,
  '23514', null, 'a failed run needs an error code');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, error_code)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'failed', now(), 'because')$$,
  '23514', null, 'an error code outside the fixed set is refused');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, finished_at)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'succeeded', now())$$,
  '23514', null, 'a finished result needs its provenance (model, prompt version, provider)');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, model, prompt_version, provider, problems)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'succeeded', now(), 'm', 'v1', 'p', array['negative_total'])$$,
  '23514', null, 'a result with problems is needs_review, never succeeded');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, model, prompt_version, provider, currency)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'succeeded', now(), 'm', 'v1', 'p', 'eur')$$,
  '23514', null, 'a currency must be three capital letters');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, model, prompt_version, provider, confidence)
    values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'succeeded', now(), 'm', 'v1', 'p', '{"vendor_name": 2}')$$,
  '23514', null, 'a confidence above 1 is refused');
select is(public.valid_extraction_confidence('{"mystery": 0.5}'), false, 'a confidence for an unknown field is refused');
select is(public.valid_extraction_confidence('[0.5]'), false, 'a confidence that is not an object is refused');
select is(public.valid_extraction_confidence('{"vendor_name": "high"}'), false, 'a confidence that is not a number is refused');
select is(public.valid_extraction_confidence('{"vendor_name": 0, "total_minor": 1}'), true, 'confidences of exactly 0 and 1 are fine');
select lives_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status, started_at, finished_at, error_code)
    values ('a3a3a3a3-0000-0000-0000-000000000003', pg_temp.iid('30'), 'failed', now(), now(), 'provider_unavailable')$$,
  'a failed run with a known error code is accepted');
delete from public.invoice_extractions;
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status)
    select 'a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'running' from generate_series(1, 2)$$,
  '23505', null, 'at most one run in progress per invoice, even for the table owner');

-- Direct access ------------------------------------------------------------------------------
select tests.act_as_anon();
select throws_ok($$select * from public.invoice_extractions$$, '42501', null, 'anon cannot read runs');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('1'))$$, '42501', null, 'anon cannot start a run');
reset role;

select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select throws_ok(
  $$insert into public.invoice_extractions (org_id, invoice_id, status) values ('a3a3a3a3-0000-0000-0000-000000000001', pg_temp.iid('1'), 'running')$$,
  '42501', null, 'a member cannot insert a run directly');
select throws_ok($$update public.invoice_extractions set status = 'succeeded'$$, '42501', null, 'a member cannot update a run directly');
select throws_ok($$delete from public.invoice_extractions$$, '42501', null, 'a member cannot delete a run directly');
reset role;

-- start_extraction: who and which invoice ------------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000004');   -- owner of Org Y
select throws_ok($$select * from public.start_extraction(pg_temp.iid('1'))$$, 'P0001', 'not_found', 'a stranger cannot start a run on another organization''s invoice');
select throws_ok($$select * from public.start_extraction('b3b3b3b3-0000-0000-0000-0000000000ff')$$, 'P0001', 'not_found', 'an unknown invoice looks the same');
reset role;

select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('20'))$$, 'P0001', 'not_found', 'a member cannot start a run on another organization''s invoice');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('5'))$$, 'P0001', 'not_found', 'a pending upload cannot be extracted, and looks like a missing invoice');
select throws_ok($$select * from public.start_extraction(null)$$, 'P0001', 'not_found', 'a missing invoice id is not found');
reset role;

-- start_extraction: success --------------------------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select results_eq(
  $$select content_sha256 = repeat('a', 64), content_type, size_bytes, org_id, storage_path = org_id::text || '/' || pg_temp.iid('1')::text
      from public.start_extraction(pg_temp.iid('1'))$$,
  $$values (true, 'application/pdf', 2048, 'a3a3a3a3-0000-0000-0000-000000000001'::uuid, true)$$,
  'a member starts a run and gets the file facts the agent must verify, and the storage path');
reset role;
select set_config('t.run1', (select id::text from public.invoice_extractions where invoice_id = pg_temp.iid('1')), false);
select results_eq(
  $$select status::text, requested_by, org_id, finished_at is null, vendor_name is null from public.invoice_extractions where id = current_setting('t.run1')::uuid$$,
  $$values ('running', 'f3f3f3f3-0000-0000-0000-000000000002'::uuid, 'a3a3a3a3-0000-0000-0000-000000000001'::uuid, true, true)$$,
  'the run is recorded as running, for the requester and the invoice''s organization');

select tests.act_as('f3f3f3f3-0000-0000-0000-000000000003');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('1'))$$, 'P0001', 'run_in_progress', 'a second run on the same invoice is refused while one is in progress');
select is(
  (select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.iid('1')), 1, 'every member sees the run in progress');
reset role;

-- who may record or fail a run ------------------------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000003');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid)$$, 'P0001', 'not_found', 'only the member who started a run can record its result');
select throws_ok($$select public.fail_extraction(current_setting('t.run1')::uuid, 'invalid_answer', 'x')$$, 'P0001', 'not_found', 'only the member who started a run can fail it');
reset role;
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000004');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid)$$, 'P0001', 'not_found', 'a stranger cannot record into another organization''s run');
select throws_ok($$select pg_temp.record('b3b3b3b3-0000-0000-0000-0000000000ff')$$, 'P0001', 'not_found', 'an unknown run looks the same');
reset role;

-- record_extraction: structurally invalid results -------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid, cur => 'eur')$$, 'P0001', 'invalid_result', 'a lowercase currency is invalid');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid, conf => '{"vendor_name":1.5}')$$, 'P0001', 'invalid_result', 'a confidence above 1 is invalid');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid, conf => '{"mystery":0.5}')$$, 'P0001', 'invalid_result', 'a confidence for an unknown field is invalid');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid, conf => '{"vendor_name":0.9}')$$, 'P0001', 'invalid_result', 'a field with a value but no confidence is invalid');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid, overall => 1.2)$$, 'P0001', 'invalid_result', 'an overall confidence above 1 is invalid');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid, vendor => repeat('v', 201))$$, 'P0001', 'invalid_result', 'a vendor name over 200 characters is invalid');
select throws_ok($$select public.fail_extraction(current_setting('t.run1')::uuid, 'because', 'x')$$, 'P0001', 'invalid_error_code', 'an unknown error code is refused');
reset role;
select is((select status::text from public.invoice_extractions where id = current_setting('t.run1')::uuid), 'running', 'refused results leave the run running');

-- record_extraction: success, flagged, and finished -------------------------------------------------
select set_config('t.invoice1_before', (select to_jsonb(i)::text from public.invoices i where i.id = pg_temp.iid('1')), false);

select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select lives_ok($$select pg_temp.record(current_setting('t.run1')::uuid)$$, 'the requester records a valid result');
select throws_ok($$select pg_temp.record(current_setting('t.run1')::uuid)$$, 'P0001', 'already_finished', 'a finished run cannot be recorded again');
select throws_ok($$select public.fail_extraction(current_setting('t.run1')::uuid, 'invalid_answer', 'x')$$, 'P0001', 'already_finished', 'a finished run cannot be failed afterwards');
reset role;
select results_eq(
  $$select status::text, vendor_name, invoice_number, invoice_date, due_date, currency, total_minor, tax_minor,
           overall_confidence, model, prompt_version, provider, input_tokens, output_tokens, duration_ms, used_vision,
           finished_at is not null, (confidence ->> 'total_minor')::numeric, cardinality(problems)
      from public.invoice_extractions where id = current_setting('t.run1')::uuid$$,
  $$values ('succeeded', 'Acme GmbH', 'INV-1', date '2026-12-01', date '2026-12-31', 'EUR', 123456::bigint, 19706::bigint,
            0.900::numeric, 'fake-model', 'v1', 'fake', 100, 50, 1200, false, true, 0.95::numeric, 0)$$,
  'the result, its confidences and its provenance are stored');
select is(
  (select to_jsonb(i)::text from public.invoices i where i.id = pg_temp.iid('1')),
  current_setting('t.invoice1_before'), 'a run never changes the invoice row');

-- a result with problems is stored as needs_review, implausible values and all
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select set_config('t.run2', (select run_id::text from public.start_extraction(pg_temp.iid('2'))), false);
select lives_ok($$select pg_temp.record(current_setting('t.run2')::uuid, problems => array['negative_total'])$$, 'a result with problems is accepted');
reset role;
select results_eq(
  $$select status::text, problems from public.invoice_extractions where id = current_setting('t.run2')::uuid$$,
  $$values ('needs_review', array['negative_total'])$$, 'and stored as needs_review with its reasons');

-- a result with nothing found is fine: every field is optional
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select set_config('t.run3', (select run_id::text from public.start_extraction(pg_temp.iid('3'))), false);
select lives_ok(
  $$select public.record_extraction(current_setting('t.run3')::uuid, null, null, null, null, null, null, null, '{}'::jsonb, 0.1, '{}', 'fake-model', 'v1', 'fake', 10, 5, 100, true)$$,
  'a result where nothing was found is accepted');
reset role;
select results_eq(
  $$select status::text, vendor_name is null and total_minor is null and currency is null, used_vision from public.invoice_extractions where id = current_setting('t.run3')::uuid$$,
  $$values ('succeeded', true, true)$$, 'every field is optional and stays null');

-- fail_extraction ---------------------------------------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select set_config('t.run4', (select run_id::text from public.start_extraction(pg_temp.iid('4'))), false);
select lives_ok(
  $$select public.fail_extraction(current_setting('t.run4')::uuid, 'provider_unavailable', E'Bad\x01 gateway ' || repeat('z', 300))$$,
  'the requester fails their own run');
reset role;
select results_eq(
  $$select status::text, error_code, char_length(error_detail), error_detail like E'%\x01%', vendor_name is null, finished_at is not null
      from public.invoice_extractions where id = current_setting('t.run4')::uuid$$,
  $$values ('failed', 'provider_unavailable', 200, false, true, true)$$,
  'a failed run keeps its code and a short detail without control characters');

-- the three-run limit counts runs that reached an answer, not provider outages ---------------------------
select pg_temp.seed_run('6', 'failed', 'invalid_answer', interval '30 minutes');
select pg_temp.seed_run('6', 'failed', 'file_refused', interval '20 minutes');
insert into public.invoice_extractions (org_id, invoice_id, requested_by, status, started_at, finished_at, model, prompt_version, provider)
select i.org_id, i.id, 'f3f3f3f3-0000-0000-0000-000000000002', 'succeeded', now() - interval '10 minutes', now() - interval '9 minutes', 'm', 'v1', 'p'
  from public.invoices i where i.id = pg_temp.iid('6');
select pg_temp.seed_run('6', 'failed', 'provider_quota', interval '8 minutes');
select pg_temp.seed_run('7', 'failed', 'invalid_answer', interval '30 minutes');
select pg_temp.seed_run('7', 'failed', 'timed_out', interval '20 minutes');
select pg_temp.seed_run('7', 'failed', 'provider_unavailable', interval '10 minutes');
select pg_temp.seed_run('7', 'failed', 'provider_unavailable', interval '9 minutes');
select pg_temp.seed_run('7', 'failed', 'provider_quota', interval '8 minutes');

select tests.act_as('f3f3f3f3-0000-0000-0000-000000000003');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('6'))$$, 'P0001', 'invoice_run_limit', 'a fourth counted run on one invoice is refused');
select lives_ok($$select * from public.start_extraction(pg_temp.iid('7'))$$, 'provider outages and quota failures do not use up the three runs');
reset role;

-- at most 2 runs in progress per member -----------------------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select set_config('t.run8', (select run_id::text from public.start_extraction(pg_temp.iid('8'))), false);
reset role;
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000003');
-- this member already has the run on invoice 7 in progress; one more is allowed, a third is not
select lives_ok($$select * from public.start_extraction(pg_temp.iid('9'))$$, 'a second run in progress for one member is allowed');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('11'))$$, 'P0001', 'too_many_running', 'a third run in progress for one member is refused');
reset role;
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000001');
select lives_ok($$select * from public.start_extraction(pg_temp.iid('11'))$$, 'the limit is per member: another member can still start one');
reset role;

-- stale runs ----------------------------------------------------------------------------------------------------
-- A run in progress for more than 5 minutes is failed (timed_out) the next time anyone starts or lists, and stops counting.
update public.invoice_extractions set started_at = now() - interval '6 minutes' where id = current_setting('t.run8')::uuid;
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select throws_ok($$select pg_temp.record(current_setting('t.run8')::uuid)$$, 'P0001', 'already_finished', 'a result arriving after 5 minutes is not recorded');
select is(
  (select count(*)::int from public.list_extractions(pg_temp.iid('8')) where status = 'failed' and error_code = 'timed_out'), 1,
  'listing an invoice reports its stale run as timed_out');
select lives_ok($$select * from public.start_extraction(pg_temp.iid('8'))$$, 'and a new run can start on that invoice');
reset role;
select is(
  (select status::text || '/' || error_code from public.invoice_extractions where id = current_setting('t.run8')::uuid), 'failed/timed_out',
  'the stale run stays failed in the table');
select is(
  (select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.iid('8') and status = 'running'), 1,
  'exactly one run is in progress on that invoice');

-- start_extraction releases a stale run by itself, without anyone listing first
select pg_temp.seed_run('12', 'running', null, interval '6 minutes', '2');
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select lives_ok($$select * from public.start_extraction(pg_temp.iid('12'))$$, 'starting a run releases a stale one on the same invoice first');
reset role;
select is(
  (select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.iid('12') and status = 'failed' and error_code = 'timed_out'), 1,
  'and the stale run is recorded as timed_out');

-- Isolation -------------------------------------------------------------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000004');
select is((select count(*)::int from public.invoice_extractions), 0, 'a member of another organization sees none of these runs');
select is((select count(*)::int from public.list_extractions(pg_temp.iid('1'))), 0, 'and list_extractions returns nothing for another organization''s invoice');
reset role;

select tests.act_as('f3f3f3f3-0000-0000-0000-000000000003');
select is((select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.iid('1')), 1, 'every member of the organization sees its runs, whoever started them');
select is((select count(*)::int from public.list_extractions(pg_temp.iid('1'))), 1, 'list_extractions returns them');
reset role;

-- A removed member loses access at once ------------------------------------------------------------------------------
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000005');
select set_config('t.run11', (select run_id::text from public.start_extraction(pg_temp.iid('10'))), false);
reset role;
delete from public.memberships where user_id = 'f3f3f3f3-0000-0000-0000-000000000005';
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000005');
select throws_ok($$select pg_temp.record(current_setting('t.run11')::uuid)$$, '42501', 'forbidden', 'a member removed mid-run cannot record the result');
select throws_ok($$select public.fail_extraction(current_setting('t.run11')::uuid, 'invalid_answer', 'x')$$, '42501', 'forbidden', 'nor fail it');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('11'))$$, 'P0001', 'not_found', 'nor start a new one');
select is((select count(*)::int from public.invoice_extractions), 0, 'nor read any run');
select is((select count(*)::int from public.list_extractions(pg_temp.iid('10'))), 0, 'nor list any');
reset role;

-- Staleness is exactly 5 minutes (pgTAP freezes now(), so runs are seeded with an age) --------------------------------------
select pg_temp.seed_run('13', 'running', null, interval '4 minutes', '2');
select pg_temp.seed_run('14', 'running', null, interval '5 minutes 1 second', '2');
select set_config('t.run13', (select id::text from public.invoice_extractions where invoice_id = pg_temp.iid('13')), false);
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000003');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('13'))$$, 'P0001', 'run_in_progress', 'a run 4 minutes old is still in progress');
reset role;
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000002');
select lives_ok($$select pg_temp.record(current_setting('t.run13')::uuid)$$, 'and its result can still be recorded');
select throws_ok($$select public.fail_extraction((select id from public.invoice_extractions where invoice_id = pg_temp.iid('14')), 'invalid_answer', 'x')$$, 'P0001', 'already_finished', 'a run 5 minutes 1 second old can no longer be failed');
reset role;

-- Stale runs in another organization do not count towards a member's 2 in progress
select pg_temp.seed_run('20', 'running', null, interval '6 minutes', '1');
select pg_temp.seed_run('21', 'running', null, interval '7 minutes', '1');
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000001');
select lives_ok($$select * from public.start_extraction(pg_temp.iid('15'))$$, 'stale runs elsewhere do not count towards the limit of 2 in progress');
reset role;

-- Daily limit: 50 runs per organization per UTC day, including provider failures ------------------------------------------
-- One run from just before UTC midnight does not count towards today.
insert into public.invoice_extractions (org_id, invoice_id, requested_by, status, started_at, finished_at, error_code)
select i.org_id, i.id, 'f3f3f3f3-0000-0000-0000-000000000006', 'failed',
       (date_trunc('day', now() at time zone 'utc') at time zone 'utc') - interval '1 minute',
       (date_trunc('day', now() at time zone 'utc') at time zone 'utc') - interval '30 seconds', 'provider_unavailable'
  from public.invoices i where i.id = pg_temp.iid('30');
insert into public.invoice_extractions (org_id, invoice_id, requested_by, status, started_at, finished_at, error_code)
select i.org_id, i.id, 'f3f3f3f3-0000-0000-0000-000000000006', 'failed',
       (date_trunc('day', now() at time zone 'utc') at time zone 'utc') + (g || ' seconds')::interval,
       (date_trunc('day', now() at time zone 'utc') at time zone 'utc') + (g || ' seconds')::interval + interval '1 second', 'provider_unavailable'
  from public.invoices i, generate_series(0, 48) g where i.id = pg_temp.iid('30');
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000006');
select lives_ok($$select * from public.start_extraction(pg_temp.iid('31'))$$, 'the 50th run of the day is allowed (a run from yesterday does not count)');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('30'))$$, 'P0001', 'daily_limit', 'the 51st run of the day is refused, even though earlier ones were provider failures');
reset role;

-- Deleting an invoice takes its runs with it -------------------------------------------------------------------------------
select cmp_ok((select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.iid('10')), '>', 0, 'fixture: the invoice that will be deleted has a run');
select tests.act_as('f3f3f3f3-0000-0000-0000-000000000001');
select lives_ok($$select public.delete_invoice(pg_temp.iid('10'))$$, 'the owner deletes the invoice');
reset role;
select is((select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.iid('10')), 0, 'its runs are gone with it');

select * from finish();
rollback;
