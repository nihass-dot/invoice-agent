-- The storage cap for everyone, probable duplicates, and reopening a rejected invoice (specs 002 and 004).
begin;
select plan(14);

create function pg_temp.u(n int) returns uuid language sql immutable as $$ select ('2600a0a0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.org(n int) returns uuid language sql immutable as $$ select ('2600b0b0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$ select ('2600c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.err(q text) returns text language plpgsql as $$
begin execute q; return 'no error'; exception when others then return sqlerrm; end;
$$;
select tests.create_user(pg_temp.u(1), 'o-limits@example.com'), tests.create_user(pg_temp.u(2), 'a-limits@example.com');
insert into public.organizations (id, name, slug, created_by)
values (pg_temp.org(1), 'Limits', 'limits-org', pg_temp.u(1)), (pg_temp.org(2), 'Other', 'other-limits', pg_temp.u(1));
insert into public.memberships (org_id, user_id, role) values (pg_temp.org(1), pg_temp.u(1), 'owner'), (pg_temp.org(1), pg_temp.u(2), 'admin');

create function pg_temp.invoice(n int, org int default 1, bytes int default 1000) returns void language sql as $$
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(org), pg_temp.u(1), 'file.pdf', 'application/pdf', bytes, encode(sha256(convert_to('limits' || n, 'UTF8')), 'hex'), 'uploaded', now());
$$;

-- A limit high enough that only the reasons under test show.
insert into public.approval_settings (org_id, auto_approve_max_minor) values (pg_temp.org(1), 100000), (pg_temp.org(2), 100000);

-- Probable duplicates --------------------------------------------------------------------------------------------
create function pg_temp.judged(n int, org int, vendor text, number text, total bigint) returns text language plpgsql as $$
declare r uuid; out text;
begin
  perform pg_temp.invoice(n, org);
  r := public.enqueue_approval_run(pg_temp.i(n));
  perform public.wf_start_run(r, pg_temp.i(n));
  insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, vendor_name, invoice_number, total_minor, currency,
      confidence, overall_confidence, problems, model, prompt_version, provider, recorded_by)
  values (pg_temp.org(org), pg_temp.i(n), 'succeeded', now(), vendor, number, total, 'USD',
      '{"total_minor": 0.99, "currency": 0.99}', 0.99, '{}', 'fake', 'v1', 'fake', 'workflow');
  select array_to_string(e.reasons, ',') into out from public.wf_evaluate_rules(r, pg_temp.i(n)) e;
  return out;
end;
$$;
select is(pg_temp.judged(1, 1, 'Acme', 'INV-1', 500), 'auto_disabled', 'the first of a bill is no duplicate');
select is(pg_temp.judged(2, 1, ' ACME ', 'inv-1', 500), 'auto_disabled,possible_duplicate', 'the same bill again is, whatever the capitals');
select is(pg_temp.judged(3, 1, 'Acme', 'INV-1', 501), 'auto_disabled', 'another total is another bill');
select is(pg_temp.judged(4, 2, 'Acme', 'INV-1', 500), 'auto_disabled', 'another organization''s bills are not looked at');
insert into public.invoice_extractions (org_id, invoice_id, status, started_at, finished_at, vendor_name, invoice_number, total_minor, currency,
    confidence, overall_confidence, problems, model, prompt_version, provider, recorded_by)
values (pg_temp.org(1), pg_temp.i(3), 'succeeded', now() + interval '1 second', now() + interval '1 second', 'Acme', 'INV-9', 501, 'USD',
    '{}', 0.99, '{}', 'fake', 'v1', 'fake', 'workflow');
select is(pg_temp.judged(5, 1, 'Acme', 'INV-1', 501), 'auto_disabled', 'a reading that a newer one replaced does not count');

-- Reopening a rejected invoice -------------------------------------------------------------------------------------
select pg_temp.invoice(10);
select public.enqueue_approval_run(pg_temp.i(10));
update public.approval_runs set status = 'completed', started_at = now(), finished_at = now(), outcome = 'rejected' where invoice_id = pg_temp.i(10);
update public.invoices set status = 'rejected' where id = pg_temp.i(10);
select tests.act_as(pg_temp.u(2));
select is(pg_temp.err(format('select public.reopen_invoice(%L, %L)', pg_temp.i(10), 'Wrong click')), 'forbidden', 'an admin cannot reopen a rejection');
reset role; select tests.act_as(pg_temp.u(1));
select is(pg_temp.err(format('select public.reopen_invoice(%L)', pg_temp.i(10))), 'reason_required', 'the owner has to say why');
select is(pg_temp.err(format('select public.reopen_invoice(%L, %L)', pg_temp.i(10), repeat('a', 501))), 'reason_too_long', 'briefly');
select is(pg_temp.err(format('select public.reopen_invoice(%L, %L)', pg_temp.i(10), 'Wrong click')), 'no error', 'then it is reopened');
select results_eq(format('select note from public.list_timeline(%L) where event = %L', pg_temp.i(10), 'reopened'), $$values ('Wrong click')$$, 'and the timeline keeps the reason');
reset role;
select results_eq($$select status::text from public.invoices where id = pg_temp.i(10)$$, $$values ('processing')$$, 'it is being processed again');

-- All organizations together ---------------------------------------------------------------------------------------
select pg_temp.invoice(n, 2, 4194304) from generate_series(100, 323) n;
select lives_ok($$select pg_temp.invoice(400, 1, 4000000)$$, 'under 900 MB an upload is accepted');
select throws_ok($$select pg_temp.invoice(401, 1, 4194304)$$, 'storage_full', 'and none past it');
select is(has_function_privilege('authenticated', 'public.refuse_upload_when_full()', 'execute'), false, 'the check is not callable');

select * from finish();
rollback;
