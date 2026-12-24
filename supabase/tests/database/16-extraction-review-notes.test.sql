-- Issue #29: the low-severity notes from the spec 003 T1 review (migration 20261225100000_extraction_review_notes).
-- The running run is named on `run_in_progress`, a stale run ends at started_at + 5 minutes, problem reasons are never
-- null or blank, failure details lose invisible and direction characters, and the limits T1 left untested are pinned.
begin;
select plan(40);

select tests.create_user('f4f4f4f4-0000-0000-0000-000000000001', 'rn-owner@example.com');
select tests.create_user('f4f4f4f4-0000-0000-0000-000000000002', 'rn-member@example.com');
select tests.create_user('f4f4f4f4-0000-0000-0000-000000000003', 'rn-member2@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('a4a4a4a4-0000-0000-0000-000000000001', 'Org Notes', 'org-notes-ext', 'f4f4f4f4-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('a4a4a4a4-0000-0000-0000-000000000001', 'f4f4f4f4-0000-0000-0000-000000000001', 'owner'),
  ('a4a4a4a4-0000-0000-0000-000000000001', 'f4f4f4f4-0000-0000-0000-000000000002', 'member'),
  ('a4a4a4a4-0000-0000-0000-000000000001', 'f4f4f4f4-0000-0000-0000-000000000003', 'member');

-- Fixtures -----------------------------------------------------------------------------------
create function pg_temp.iid(inv_id text) returns uuid language sql as $$
  select ('b4b4b4b4-0000-0000-0000-' || lpad(inv_id, 12, '0'))::uuid;
$$;
create function pg_temp.inv(inv_id text) returns void language sql as $$
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.iid(inv_id), 'a4a4a4a4-0000-0000-0000-000000000001', 'f4f4f4f4-0000-0000-0000-000000000001',
          'notes-' || inv_id || '.pdf', 'application/pdf', 2048, lpad(inv_id, 64, 'e'), 'uploaded', now());
$$;
-- A run inserted directly (as the table owner), `age` ago.
create function pg_temp.seed_run(inv_id text, run_status text, age interval, who text default '2') returns uuid language sql as $$
  insert into public.invoice_extractions (org_id, invoice_id, requested_by, status, started_at, finished_at, error_code)
  values ('a4a4a4a4-0000-0000-0000-000000000001', pg_temp.iid(inv_id), ('f4f4f4f4-0000-0000-0000-00000000000' || who)::uuid,
          run_status::public.extraction_status, now() - age,
          case when run_status = 'running' then null else now() - age + interval '10 seconds' end,
          case when run_status = 'failed' then 'internal_error' end)
  returning id;
$$;
-- The DETAIL of the error a statement raises, or null if it raises none.
create function pg_temp.err_detail(q text) returns text language plpgsql as $$
declare d text;
begin
  execute q;
  return null;
exception when others then
  get stacked diagnostics d = pg_exception_detail;
  return nullif(d, '');
end;
$$;
-- record_extraction with every argument that the limit tests vary.
create function pg_temp.rec(run uuid, problems text[] default '{}', total bigint default 123456,
  inv_no text default 'INV-1', model text default 'fake-model', prompt text default 'v1', provider text default 'fake',
  t_in integer default 100, t_out integer default 50, took integer default 1200) returns void language sql as $$
  select public.record_extraction(run, 'Acme GmbH', inv_no, date '2026-12-01', date '2026-12-31', 'EUR', total, 0,
    '{"vendor_name":0.9,"invoice_number":0.9,"invoice_date":0.9,"due_date":0.8,"currency":0.99,"total_minor":0.95,"tax_minor":0.9}',
    0.9, problems, model, prompt, provider, t_in, t_out, took, false);
$$;

select pg_temp.inv('1');  -- run_in_progress names the running run
select pg_temp.inv('2');  -- a stale run released by start_extraction
select pg_temp.inv('3');  -- a stale run released by list_extractions
select pg_temp.inv('4');  -- record_extraction limits
select pg_temp.inv('5');  -- fail_extraction details
select pg_temp.inv('6');  -- list order
select pg_temp.inv('7');  -- a run whose problems are exactly at the limits

-- Privileges ----------------------------------------------------------------------------------
select is(has_function_privilege('anon', 'public.record_extraction(uuid, text, text, date, date, text, bigint, bigint, jsonb, numeric, text[], text, text, text, integer, integer, integer, boolean)', 'execute'),
  false, 'anon cannot call record_extraction');
select is(has_function_privilege('authenticated', 'public.record_extraction(uuid, text, text, date, date, text, bigint, bigint, jsonb, numeric, text[], text, text, text, integer, integer, integer, boolean)', 'execute'),
  true, 'a signed-in user can call record_extraction (the function checks who)');
select is(has_function_privilege('authenticated', 'public.clean_extraction_detail(text)', 'execute'), false,
  'the detail cleaner is internal: clients cannot call it');
select is(has_function_privilege('authenticated', 'public.valid_extraction_problems(text[])', 'execute'), false,
  'the problems check is internal: clients cannot call it');

-- run_in_progress names the running run ------------------------------------------------------------
select set_config('t.running', pg_temp.seed_run('1', 'running', interval '1 minute', '1')::text, false);
select tests.act_as('f4f4f4f4-0000-0000-0000-000000000003');
select throws_ok($$select * from public.start_extraction(pg_temp.iid('1'))$$, 'P0001', 'run_in_progress',
  'a second run is still refused while one is in progress');
select is(pg_temp.err_detail($$select * from public.start_extraction(pg_temp.iid('1'))$$), current_setting('t.running'),
  'the refusal names the running run, so the app can point at it');
reset role;
select tests.act_as_anon();
select is(pg_temp.err_detail($$select * from public.start_extraction(pg_temp.iid('1'))$$), null,
  'a caller who is not signed in learns nothing about the run');
reset role;

-- A stale run ends when it timed out, not when it was noticed -----------------------------------------
select set_config('t.stale2', pg_temp.seed_run('2', 'running', interval '2 hours')::text, false);
select tests.act_as('f4f4f4f4-0000-0000-0000-000000000002');
select ok((select count(*) = 1 from public.start_extraction(pg_temp.iid('2'))), 'a stale run does not block a new one');
reset role;
select results_eq(
  $$select status::text, error_code, finished_at = started_at + interval '5 minutes' from public.invoice_extractions where id = current_setting('t.stale2')::uuid$$,
  $$values ('failed', 'timed_out', true)$$,
  'start_extraction records a stale run as timed out at started_at + 5 minutes');

select set_config('t.stale3', pg_temp.seed_run('3', 'running', interval '1 day')::text, false);
select tests.act_as('f4f4f4f4-0000-0000-0000-000000000001');
select is((select status::text from public.list_extractions(pg_temp.iid('3')) where id = current_setting('t.stale3')::uuid), 'failed',
  'list_extractions shows a stale run as failed');
reset role;
select results_eq(
  $$select error_code, finished_at = started_at + interval '5 minutes' from public.invoice_extractions where id = current_setting('t.stale3')::uuid$$,
  $$values ('timed_out', true)$$,
  'list_extractions records it as ending at started_at + 5 minutes too');

-- Deleting an invoice while a run starts ----------------------------------------------------------
select ok(pg_get_functiondef('public.start_extraction(uuid)'::regprocedure) ~ 'for key share',
  'start_extraction holds the invoice row, so a concurrent delete waits for it');
select ok(pg_get_functiondef('public.start_extraction(uuid)'::regprocedure) ~ 'foreign_key_violation',
  'a delete that still wins the race is reported as not_found, not as a raw foreign-key error');

-- record_extraction: limits not covered by T1 --------------------------------------------------------
select tests.act_as('f4f4f4f4-0000-0000-0000-000000000002');
select set_config('t.run4', (select run_id::text from public.start_extraction(pg_temp.iid('4'))), true);
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, problems => array['total_is_negative', null])$$,
  'P0001', 'invalid_result', 'a null problem reason is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, problems => array[''])$$,
  'P0001', 'invalid_result', 'an empty problem reason is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, problems => array['   '])$$,
  'P0001', 'invalid_result', 'a blank problem reason is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, problems => array_fill('p'::text, array[21]))$$,
  'P0001', 'invalid_result', '21 problems are refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, problems => array[repeat('p', 1001)])$$,
  'P0001', 'invalid_result', 'problems longer than 1000 characters in all are refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, total => 1000000000000001)$$,
  'P0001', 'invalid_result', 'a total above the amount cap is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, total => -1000000000000001)$$,
  'P0001', 'invalid_result', 'a total below minus the amount cap is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, inv_no => repeat('9', 101))$$,
  'P0001', 'invalid_result', 'an invoice number of 101 characters is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, inv_no => '')$$,
  'P0001', 'invalid_result', 'an empty invoice number is refused (no number is null)');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, model => repeat('m', 101))$$,
  'P0001', 'invalid_result', 'a model name of 101 characters is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, prompt => repeat('v', 101))$$,
  'P0001', 'invalid_result', 'a prompt version of 101 characters is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, provider => repeat('p', 101))$$,
  'P0001', 'invalid_result', 'a provider name of 101 characters is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, t_in => -1)$$,
  'P0001', 'invalid_result', 'a negative input token count is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, t_out => -1)$$,
  'P0001', 'invalid_result', 'a negative output token count is refused');
select throws_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, took => -1)$$,
  'P0001', 'invalid_result', 'a negative duration is refused');
select lives_ok($$select pg_temp.rec(current_setting('t.run4')::uuid, total => 1000000000000000, inv_no => repeat('9', 100),
  model => repeat('m', 100), prompt => repeat('v', 100), provider => repeat('p', 100), t_in => 0, t_out => 0, took => 0)$$,
  'values exactly at every limit are recorded');
reset role;

select tests.act_as('f4f4f4f4-0000-0000-0000-000000000003');
select set_config('t.run7', (select run_id::text from public.start_extraction(pg_temp.iid('7'))), true);
select lives_ok($$select pg_temp.rec(current_setting('t.run7')::uuid, problems => array_fill(repeat('p', 49), array[20]))$$,
  '20 problems of 1000 characters in all (with separators) are recorded');
reset role;
select is((select status::text from public.invoice_extractions where id = current_setting('t.run7')::uuid), 'needs_review',
  'a result with problems needs review');

-- fail_extraction: the detail ---------------------------------------------------------------------
select tests.act_as('f4f4f4f4-0000-0000-0000-000000000001');
select set_config('t.run5', (select run_id::text from public.start_extraction(pg_temp.iid('5'))), true);
select throws_ok($$select public.fail_extraction(current_setting('t.run5')::uuid, null, 'x')$$,
  'P0001', 'invalid_error_code', 'a null error code is refused');
select throws_ok($$select public.fail_extraction(current_setting('t.run5')::uuid, 'made_up', 'x')$$,
  'P0001', 'invalid_error_code', 'an unknown error code is refused');
select lives_ok(
  $$select public.fail_extraction(current_setting('t.run5')::uuid, 'internal_error',
      'ok' || U&'\202E' || 'evil' || U&'\202C' || U&'\200B' || U&'\2066' || 'x' || U&'\2069' || U&'\FEFF' || U&'\061C' || chr(10) || 'y' || repeat('z', 300))$$,
  'a detail with direction, zero-width and control characters is accepted');
reset role;
select is((select left(error_detail, 8) from public.invoice_extractions where id = current_setting('t.run5')::uuid), 'okevilxy',
  'direction, zero-width and control characters are removed from the detail');
select is((select char_length(error_detail) from public.invoice_extractions where id = current_setting('t.run5')::uuid), 200,
  'the detail is cut to 200 characters after cleaning');
select is(public.clean_extraction_detail(U&'\200B\200E\2060'), null, 'a detail of invisible characters only is stored as no detail');
select is(public.clean_extraction_detail('a' || U&'\200C' || 'b'), 'ab', 'a zero-width non-joiner is removed');

-- list_extractions: newest first --------------------------------------------------------------------
select pg_temp.seed_run('6', 'failed', interval '3 hours');
select pg_temp.seed_run('6', 'failed', interval '1 hour');
select pg_temp.seed_run('6', 'failed', interval '2 hours');
select tests.act_as('f4f4f4f4-0000-0000-0000-000000000002');
select ok(
  (select bool_and(ok) from (
     select started_at >= lead(started_at) over (order by ordinality) or lead(started_at) over (order by ordinality) is null as ok
       from public.list_extractions(pg_temp.iid('6')) with ordinality) s),
  'list_extractions returns runs newest first');
select is((select count(*)::int from public.list_extractions(pg_temp.iid('6'))), 3, 'every run of the invoice is listed');
reset role;

select * from finish();
rollback;
