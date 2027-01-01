-- Spec 004 T3: `rules.v1`. Every reason, every boundary, and that nothing but stored facts decides.
begin;
select plan(48);

create function pg_temp.org() returns uuid language sql immutable as $$ select '2200b0b0-0000-0000-0000-000000000001'::uuid $$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$
  select ('2200c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
select tests.create_user('2200a0a0-0000-0000-0000-000000000001', 'o-rules@example.com');
insert into public.organizations (id, name, slug, created_by) values (pg_temp.org(), 'Rules', 'rules-org', '2200a0a0-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values (pg_temp.org(), '2200a0a0-0000-0000-0000-000000000001', 'owner');
-- Up to 100.00 USD at 0.90 or better, and plenty a day (the day's limit is tested in 27).
insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor, auto_approve_daily_max_minor, min_confidence, currency) values (pg_temp.org(), true, 10000, 1000000, 0.90, 'USD');

create function pg_temp.started(n int) returns uuid language plpgsql as $$
declare r uuid;
begin
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(), '2200a0a0-0000-0000-0000-000000000001', 'file.pdf', 'application/pdf', 1000, encode(sha256(convert_to('rules' || n, 'UTF8')), 'hex'), 'uploaded', now());
  r := public.enqueue_approval_run(pg_temp.i(n));
  perform public.wf_start_run(r, pg_temp.i(n));
  return r;
end;
$$;
create function pg_temp.reading(n int, total bigint default 5000, cur text default 'USD', vendor text default 'Acme', overall numeric default 0.95,
    conf_total numeric default 0.95, conf_cur numeric default 0.95, by_ text default 'workflow', st text default 'succeeded', age interval default '1 minute') returns uuid language sql as $$
  insert into public.invoice_extractions (org_id, invoice_id, requested_by, status, started_at, finished_at, error_code, vendor_name, total_minor, currency,
      confidence, overall_confidence, problems, model, prompt_version, provider, recorded_by)
  select pg_temp.org(), pg_temp.i(n), null, st::public.extraction_status, now() - age, case when st <> 'running' then now() end, case when st = 'failed' then 'invalid_answer' end,
         case when ok then vendor end, case when ok then total end, case when ok then cur end,
         case when ok then jsonb_strip_nulls(jsonb_build_object('vendor_name', 0.95, 'total_minor', conf_total, 'currency', conf_cur)) end, case when ok then overall end,
         case when ok then case when st = 'needs_review' then array['total_mismatch'] else '{}'::text[] end end,
         case when ok then 'fake' end, case when ok then 'v1' end, case when ok then 'fake' end, by_
    from (select st in ('succeeded', 'needs_review') as ok) s
  returning id;
$$;
create function pg_temp.verdict(n int) returns text language sql as $$
  select e.decision || ':' || array_to_string(e.reasons, ',')
    from public.approval_runs r, public.wf_evaluate_rules(r.id, r.invoice_id) e where r.invoice_id = pg_temp.i($1) and r.finished_at is null;
$$;
create function pg_temp.rules(on_ boolean default true, max_ bigint default 10000, conf numeric default 0.90, cur text default 'USD') returns void language sql as $$
  update public.approval_settings set auto_approve_enabled = on_, auto_approve_max_minor = max_, auto_approve_daily_max_minor = 1000000, min_confidence = conf, currency = cur where org_id = pg_temp.org();
$$;

-- The one way to an automatic approval, and each step off it -------------------------------------------------
select pg_temp.started(1), pg_temp.reading(1);
select is(pg_temp.verdict(1), 'auto_approve:', 'small, clear, complete, read by the workflow: approved by the rules');
select pg_temp.started(2), pg_temp.reading(2, total => 10000);
select is(pg_temp.verdict(2), 'auto_approve:', 'exactly at the limit: approved');
select pg_temp.started(3), pg_temp.reading(3, total => 10001);
select is(pg_temp.verdict(3), 'needs_human:above_limit', 'one cent over: a person');
select pg_temp.started(4), pg_temp.reading(4, overall => 0.900, conf_total => 0.90, conf_cur => 0.90);
select is(pg_temp.verdict(4), 'auto_approve:', 'exactly at the confidence floor: approved');
select pg_temp.started(5), pg_temp.reading(5, overall => 0.899);
select is(pg_temp.verdict(5), 'needs_human:low_confidence', 'overall 0.899 against 0.90: a person');
select pg_temp.started(6), pg_temp.reading(6, conf_total => 0.899);
select is(pg_temp.verdict(6), 'needs_human:low_confidence', 'an unsure total is enough');
select pg_temp.started(7), pg_temp.reading(7, conf_cur => 0.8999999);
select is(pg_temp.verdict(7), 'needs_human:low_confidence', 'so is an unsure currency, by a hair');
select pg_temp.started(8), pg_temp.reading(8, overall => null);
select is(pg_temp.verdict(8), 'needs_human:low_confidence', 'no overall confidence counts as none');
select pg_temp.started(9), pg_temp.reading(9, conf_total => null);
select is(pg_temp.verdict(9), 'needs_human:low_confidence', 'nor does a total without one pass');
select pg_temp.started(38), pg_temp.reading(38, conf_cur => null);
select is(pg_temp.verdict(38), 'needs_human:low_confidence', 'nor a currency without one');
select pg_temp.started(10), pg_temp.reading(10, cur => 'EUR', total => 1);
select is(pg_temp.verdict(10), 'needs_human:other_currency', 'another currency: a person, even for one cent');
select pg_temp.started(11), pg_temp.reading(11, cur => 'EUR', total => 99999);
select is(pg_temp.verdict(11), 'needs_human:other_currency', 'and it is not compared with a limit in dollars');
select pg_temp.started(12), pg_temp.reading(12, total => 0);
select is(pg_temp.verdict(12), 'needs_human:zero_total', 'a total of zero: a person');
select pg_temp.started(13), pg_temp.reading(13, total => -1);
select is(pg_temp.verdict(13), 'needs_human:negative_total', 'a credit note: a person');
select pg_temp.started(14), pg_temp.reading(14, total => null);
select is(pg_temp.verdict(14), 'needs_human:missing_total', 'no total: a person');
select pg_temp.started(15), pg_temp.reading(15, cur => null);
select is(pg_temp.verdict(15), 'needs_human:missing_currency', 'no currency: a person');
select pg_temp.started(16), pg_temp.reading(16, vendor => null);
select is(pg_temp.verdict(16), 'needs_human:missing_vendor', 'no vendor: a person');
select pg_temp.started(17), pg_temp.reading(17, vendor => '  ');
select is(pg_temp.verdict(17), 'needs_human:missing_vendor', 'a blank vendor is none');
select pg_temp.started(18), pg_temp.reading(18, st => 'needs_review');
select is(pg_temp.verdict(18), 'needs_human:needs_review', 'a reading with problems: a person');

select pg_temp.started(40 + n), pg_temp.reading(40 + n, vendor => v) from (values (1, E'\t'), (2, U&'\00A0'), (3, U&'\200B'), (4, U&'\00A0\200B\2060'), (5, U&'\3000\200D')) s(n, v);
select is_empty($$select n from generate_series(41, 45) n where pg_temp.verdict(n) <> 'needs_human:missing_vendor'$$, 'nor is one that cannot be seen');

-- Who recorded it, and which reading counts --------------------------------------------------------------------
select pg_temp.started(19), pg_temp.reading(19, by_ => 'member');
select is(pg_temp.verdict(19), 'needs_human:member_recorded', 'a perfect reading recorded by a member is never enough');
select pg_temp.started(20), pg_temp.reading(20, by_ => 'member', age => '2 minutes'), pg_temp.reading(20);
select is(pg_temp.verdict(20), 'auto_approve:', 'the workflow''s newer reading counts, not the member''s before it');
select pg_temp.started(21), pg_temp.reading(21, age => '2 minutes'), pg_temp.reading(21, by_ => 'member');
select is(pg_temp.verdict(21), 'needs_human:member_recorded', 'a member''s newer reading is not skipped over');
select pg_temp.started(22);
select is(pg_temp.verdict(22), 'needs_human:extraction_failed', 'never read: a person');
select pg_temp.started(23), pg_temp.reading(23, age => '2 minutes'), pg_temp.reading(23, st => 'failed');
select is(pg_temp.verdict(23), 'needs_human:extraction_failed', 'an older good reading does not stand in for a failed one');
select pg_temp.started(24), pg_temp.reading(24, st => 'running');
select is(pg_temp.verdict(24), 'needs_human:extraction_failed', 'nor is an unfinished one waited for');

-- The settings -----------------------------------------------------------------------------------------------------
select pg_temp.rules(on_ => false);
select pg_temp.started(25), pg_temp.reading(25);
select is(pg_temp.verdict(25), 'needs_human:auto_disabled', 'switched off: a person, whatever the invoice');
select pg_temp.started(26), pg_temp.reading(26, total => 20000, cur => 'EUR', vendor => null, overall => 0.1, by_ => 'member', st => 'needs_review');
select is(pg_temp.verdict(26), 'needs_human:auto_disabled,member_recorded,needs_review,missing_vendor,other_currency,low_confidence', 'every reason is listed, in a fixed order');
delete from public.approval_settings where org_id = pg_temp.org();
select pg_temp.started(27), pg_temp.reading(27, total => 1);
select is(pg_temp.verdict(27), 'needs_human:auto_disabled,above_limit', 'without settings nothing is approved automatically');
insert into public.approval_settings (org_id, auto_approve_enabled) values (pg_temp.org(), true);
select pg_temp.started(28), pg_temp.reading(28, total => 1);
select is(pg_temp.verdict(28), 'needs_human:above_limit', 'nor when it is switched on and no amount is set');

select pg_temp.rules();
select pg_temp.started(29), pg_temp.reading(29);
select pg_temp.rules(on_ => false);
select is(pg_temp.verdict(29), 'auto_approve:', 'a change after the start does not reach the run');
select pg_temp.rules();
insert into public.invoices (id, org_id, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
values (pg_temp.i(30), pg_temp.org(), 'file.pdf', 'application/pdf', 1000, encode(sha256('rules30'), 'hex'), 'uploaded', now());
select public.enqueue_approval_run(pg_temp.i(30));
select pg_temp.rules(on_ => false);
select public.wf_start_run(id, invoice_id) from public.approval_runs where invoice_id = pg_temp.i(30);
select pg_temp.reading(30);
select is(pg_temp.verdict(30), 'needs_human:auto_disabled', 'a change while the run waited to start does');
select pg_temp.rules();

-- A reopened invoice ------------------------------------------------------------------------------------------------
select pg_temp.started(31), pg_temp.reading(31);
select public.wf_finalize(id, invoice_id, 'failed', 'internal_error') from public.approval_runs where invoice_id = pg_temp.i(31);
select public.enqueue_approval_run(pg_temp.i(31), true);
select public.wf_start_run(id, invoice_id) from public.approval_runs where invoice_id = pg_temp.i(31) and n = 2;
select is(pg_temp.verdict(31), 'needs_human:reopened', 'a reopened invoice always goes to a person');

-- What is kept, and that it is decided once ----------------------------------------------------------------------------
select results_eq($$select rules_version, rules_decision, rules_reasons, rules_extraction_id = (select id from public.invoice_extractions where invoice_id = pg_temp.i(1)), rules_decided_at is not null from public.approval_runs where invoice_id = pg_temp.i(1)$$,
  $$values ('rules.v1', 'auto_approve', '{}'::text[], true, true)$$, 'the run keeps version, answer, reasons and reading');
select results_eq($$select actor_type, actor_id, detail - 'extraction_id' from public.audit_log where invoice_id = pg_temp.i(3) and event = 'rules_decided'$$,
  $$values ('rules', null::uuid, '{"rules_version": "rules.v1", "decision": "needs_human", "reasons": ["above_limit"]}'::jsonb)$$, 'and the timeline says the rules did it, and why');
select is((select detail ? 'extraction_id' from public.audit_log where invoice_id = pg_temp.i(22) and event = 'rules_decided'), false, 'without a reading the entry names none');
select pg_temp.reading(3, total => 1, age => '0');
select is(pg_temp.verdict(3), 'needs_human:above_limit', 'asking again gives the first answer, even after a better reading');
select is((select count(*)::int from public.audit_log where invoice_id = pg_temp.i(3) and event = 'rules_decided'), 1, 'and one entry');
select throws_ok($$select public.wf_evaluate_rules(id, pg_temp.i(2)) from public.approval_runs where invoice_id = pg_temp.i(1)$$, 'not_found', 'a run and another invoice do not go together');
insert into public.invoices (id, org_id, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
values (pg_temp.i(32), pg_temp.org(), 'file.pdf', 'application/pdf', 1000, encode(sha256('rules32'), 'hex'), 'uploaded', now());
select throws_ok($$select public.wf_evaluate_rules(public.enqueue_approval_run(pg_temp.i(32)), pg_temp.i(32))$$, 'not_active', 'a run that has not started has no answer');

-- The table refuses what the function would never write ----------------------------------------------------------------
select throws_ok($$update public.approval_runs set rules_reasons = '{}' where invoice_id = pg_temp.i(3)$$, '23514', null, 'a person is asked for a reason');
select throws_ok($$update public.approval_runs set rules_reasons = array['above_limit'] where invoice_id = pg_temp.i(1)$$, '23514', null, 'an automatic approval has nothing against it');
select throws_ok($$update public.approval_runs set rules_extraction_id = null where invoice_id = pg_temp.i(1)$$, '23514', null, 'and always a reading');
select throws_ok($$update public.approval_runs set reopened = true where invoice_id = pg_temp.i(1)$$, '23514', null, 'and is never a reopened run');
select throws_ok($$update public.approval_runs set rules_version = null where invoice_id = pg_temp.i(1)$$, '23514', null, 'and names its rules');

-- The confidence is cut, not rounded, on its way in -----------------------------------------------------------------------
create function pg_temp.record(n int, overall numeric) returns void language sql as $$
  select public.wf_record_extraction(r.id, r.invoice_id, x.extraction_id, 'Acme', null, null, null, 'USD', 5000, null,
           '{"vendor_name": 0.99, "currency": 0.99, "total_minor": 0.99}', overall, '{}', 'fake', 'v1', 'fake', 1, 1, 1, false)
    from public.approval_runs r, public.wf_start_extraction(r.id, r.invoice_id, 'first:1') x where r.invoice_id = pg_temp.i($1);
$$;
select pg_temp.started(33);
select pg_temp.record(33, 0.8996);
select is(pg_temp.verdict(33), 'needs_human:low_confidence', '0.8996 is not stored as 0.900 and let through');
select pg_temp.started(34);
select pg_temp.record(34, 0.9);
select is(pg_temp.verdict(34), 'auto_approve:', 'a reading recorded through the workflow''s own function is trusted');
select pg_temp.started(35);
select throws_ok($$select pg_temp.record(35, 1.0004)$$, 'invalid_result', 'a confidence above 1 is refused, not cut to 1');

select * from finish();
rollback;
