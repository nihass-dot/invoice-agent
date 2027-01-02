-- The monthly count of invoices (spec 002 rule 5), the day's limit of automatic approvals (spec 004 rules 4 and 5) and
-- corrections by people (spec 004 rule 24).
begin;
select plan(90);

-- People: o owner, a admin, p approver, m member (uploads) of organization 1; z owner of organization 2.
create function pg_temp.u(who text) returns uuid language sql immutable as $$
  select ('2700a0a0-0000-0000-0000-' || lpad(to_hex(ascii(who)), 12, '0'))::uuid;
$$;
create function pg_temp.org(n int default 1) returns uuid language sql immutable as $$
  select ('2700b0b0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$
  select ('2700c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.hash(t text) returns text language sql immutable as $$ select encode(sha256(convert_to('corr' || t, 'UTF8')), 'hex') $$;
create function pg_temp.err(q text) returns text language plpgsql as $$
begin execute q; return 'no error'; exception when others then return sqlerrm; end;
$$;
select tests.create_user(pg_temp.u(w), w || '-corrections@example.com') from unnest(array['o', 'a', 'p', 'm', 'z']) w;
insert into public.organizations (id, name, slug, created_by)
select pg_temp.org(n), 'Corrections ' || n, 'corrections-' || n, pg_temp.u(case n when 1 then 'o' else 'z' end) from generate_series(1, 5) n;
insert into public.memberships (org_id, user_id, role) values
  (pg_temp.org(1), pg_temp.u('o'), 'owner'), (pg_temp.org(1), pg_temp.u('a'), 'admin'), (pg_temp.org(1), pg_temp.u('p'), 'approver'),
  (pg_temp.org(1), pg_temp.u('m'), 'member');
insert into public.memberships (org_id, user_id, role) select pg_temp.org(n), pg_temp.u('z'), 'owner' from generate_series(2, 5) n;

-- 1. The count of invoices starts again every month (UTC), the stored bytes do not ------------------------------
create function pg_temp.month() returns timestamptz language sql stable as $$ select date_trunc('month', now() at time zone 'utc') at time zone 'utc' $$;
create function pg_temp.stored(o int, label text, many int, created timestamptz, bytes int default 1) returns void language sql as $$
  insert into public.invoices (org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, created_at, uploaded_at)
  select pg_temp.org(o), pg_temp.u('z'), 'f.pdf', 'application/pdf', bytes, pg_temp.hash(label || n), 'uploaded', created, created from generate_series(1, many) n;
$$;
create function pg_temp.upload(o int, label text, bytes int default 1) returns text language sql as $$
  select pg_temp.err(format('select public.create_invoice(%L, %L, %L, %s, %L)', pg_temp.org(o), 'n.pdf', 'application/pdf', bytes, pg_temp.hash(label)));
$$;
select pg_temp.stored(2, 'before', 200, pg_temp.month() - interval '1 microsecond');
select tests.act_as(pg_temp.u('z'));
select is(pg_temp.upload(2, 'first'), 'no error', '200 invoices from last month do not count');
reset role;
select pg_temp.stored(2, 'this', 198, pg_temp.month());
select tests.act_as(pg_temp.u('z'));
select is(pg_temp.upload(2, 'last'), 'no error', 'the 200th of this month is accepted');
select is(pg_temp.upload(2, 'more'), 'invoice_limit', 'the 201st is not: one from the first moment of the month counts');
reset role;
select pg_temp.stored(3, 'big', 50, pg_temp.month() - interval '40 days', 4194304);
select tests.act_as(pg_temp.u('z'));
select is(pg_temp.upload(3, 'small'), 'storage_limit', 'files from earlier months still take up the 200 MB');
reset role;

-- 2. What is approved automatically in a day ---------------------------------------------------------------------
-- Organization 4: up to 100.00 USD an invoice, 250.00 a day. Organization 5: up to 100.00, and no amount for the day.
insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor, auto_approve_daily_max_minor)
values (pg_temp.org(4), true, 10000, 25000), (pg_temp.org(1), false, 0, 0);
insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor) values (pg_temp.org(5), true, 10000);

-- An invoice that the workflow has started on, and a clear reading of it.
create function pg_temp.started(n int, o int, by_ text) returns uuid language plpgsql as $$
declare r uuid;
begin
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(o), pg_temp.u(by_), 'file.pdf', 'application/pdf', 1000, pg_temp.hash('run' || n), 'uploaded', now());
  r := public.enqueue_approval_run(pg_temp.i(n));
  perform public.wf_start_run(r, pg_temp.i(n));
  return r;
end;
$$;
create function pg_temp.run(n int) returns uuid language sql stable security definer as $$
  select a.id from public.approval_runs a where a.invoice_id = pg_temp.i($1) order by a.n desc limit 1;
$$;
create function pg_temp.begin_reading(n int, step text) returns uuid language sql as $$
  select extraction_id from public.wf_start_extraction(pg_temp.run(n), pg_temp.i(n), step);
$$;
create function pg_temp.record(n int, x uuid, total bigint, cur text default 'USD') returns void language sql as $$
  select public.wf_record_extraction(pg_temp.run(n), pg_temp.i(n), x, 'Acme', null, null, null, cur, total, null,
    '{"vendor_name": 0.99, "total_minor": 0.99, "currency": 0.99}', 0.99, '{}', 'fake', 'v1', 'fake', 1, 1, 1, false);
$$;
create function pg_temp.verdict(n int) returns text language sql as $$
  select e.decision || ':' || array_to_string(e.reasons, ',') from public.wf_evaluate_rules(pg_temp.run(n), pg_temp.i(n)) e;
$$;
create function pg_temp.judged(n int, o int, total bigint, cur text default 'USD') returns text language plpgsql as $$
begin
  perform pg_temp.started(n, o, 'z');
  perform pg_temp.record(n, pg_temp.begin_reading(n, 'first'), total, cur);
  return pg_temp.verdict(n);
end;
$$;
select is(pg_temp.judged(1, 4, 10000), 'auto_approve:', 'the first of the day is approved');
select is(pg_temp.judged(2, 4, 10000), 'auto_approve:', 'and the second');
select is(pg_temp.judged(3, 4, 5001), 'needs_human:above_daily_limit', 'one cent more than what is left: a person');
select is(pg_temp.judged(4, 4, 5000), 'auto_approve:', 'exactly what is left: approved, and what a person decides used up nothing');
select is(pg_temp.judged(5, 4, 1), 'needs_human:above_daily_limit', 'then nothing is left');
select is(pg_temp.judged(6, 4, 10001), 'needs_human:above_limit', 'an invoice that goes to a person anyway is not measured against the day');
select is(pg_temp.verdict(1), 'auto_approve:', 'asked again, an earlier answer stays');
select isnt_empty($$select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted and objsubid = 1
    and (classid::bigint << 32) | objid::bigint = hashtextextended('approval_desk.auto_approved.' || pg_temp.org(4)::text, 0)$$, 'two invoices of one organization are judged one after the other');
update public.approval_runs set rules_decided_at = (date_trunc('day', now() at time zone 'utc') at time zone 'utc') - interval '1 microsecond' where id = pg_temp.run(1);
select is(pg_temp.judged(7, 4, 10000), 'auto_approve:', 'what was approved yesterday (UTC) does not count');
select is(pg_temp.judged(8, 5, 1), 'needs_human:above_daily_limit', 'without an amount for the day nothing is approved automatically');
update public.approval_settings set auto_approve_daily_max_minor = 10000 where org_id = pg_temp.org(5);
select is(pg_temp.judged(9, 5, 10000), 'auto_approve:', 'another organization''s approvals do not count');
update public.approval_settings set currency = 'EUR', auto_approve_daily_max_minor = 10000 where org_id = pg_temp.org(4);
select is(pg_temp.judged(10, 4, 10000, 'EUR'), 'auto_approve:', 'nor do amounts in another currency');
select results_eq($$select auto_approve_daily_max_minor from public.approval_runs where id in (pg_temp.run(4), pg_temp.run(10)) order by 1$$, $$values (10000::bigint), (25000::bigint)$$,
  'each run keeps the amount it started with');

-- The settings functions.
create function pg_temp.save(o int, daily text) returns text language sql as $$
  select pg_temp.err(format('select public.update_approval_settings(%L, true, 500, 0.9, %L, 48%s)', pg_temp.org(o), 'USD', daily));
$$;
create function pg_temp.daily(o int) returns bigint language sql as $$ select auto_approve_daily_max_minor from public.get_approval_settings(pg_temp.org(o)) $$;
select tests.act_as(pg_temp.u('z'));
select is(pg_temp.daily(3), 0::bigint, 'the amount for the day is 0 until somebody sets it');
select is(pg_temp.save(3, ''), 'no error', 'the settings can be saved without it');
select is(pg_temp.daily(3), 0::bigint, 'and it is still 0');
select is(pg_temp.save(3, ', 7000'), 'no error', 'an owner sets it');
select is(pg_temp.save(3, ''), 'no error', 'a page that does not know it saves the rest');
select is(pg_temp.daily(3), 7000::bigint, 'and leaves it as it was');
select is(pg_temp.save(3, ', -1'), 'invalid_settings', 'it cannot be negative');
select is(pg_temp.save(3, ', 1000000000000001'), 'invalid_settings', 'nor without end');
select results_eq(format($$select detail ->> 'auto_approve_daily_max_minor' from public.org_events where org_id = %L and action = 'settings_changed' order by id desc limit 1$$, pg_temp.org(3)),
  $$values ('7000')$$, 'the change is recorded');
select is(pg_temp.save(1, ', 1'), 'forbidden', 'another organization''s settings stay out of reach');
reset role;

-- 3. Corrections -------------------------------------------------------------------------------------------------
-- Waiting for a person: read as 200.00 USD, or (null) never read.
create function pg_temp.waiting(n int, by_ text default 'm', total bigint default 20000) returns void language plpgsql as $$
begin
  perform pg_temp.started(n, 1, by_);
  if total is not null then
    perform pg_temp.record(n, pg_temp.begin_reading(n, 'first'), total);
  end if;
  perform pg_temp.verdict(n);
  perform public.wf_ledger(pg_temp.run(n), pg_temp.i(n), 'hold');
  perform public.wf_create_task(pg_temp.run(n), pg_temp.i(n));
end;
$$;
-- These two see every row, so that a stranger can try with the real ids.
create function pg_temp.task(n int) returns uuid language sql stable security definer as $$ select id from public.approval_tasks where run_id = pg_temp.run(n) $$;
create function pg_temp.shown(n int) returns uuid language sql stable security definer as $$ select extraction_id from public.approval_tasks where run_id = pg_temp.run(n) $$;
-- Corrects as whoever is signed in. Answers 'no error' or the code. `seen`: the values on the screen, if not the task's own.
create function pg_temp.correct(n int, total bigint, cur text default 'USD', vendor text default 'Acme', number text default null,
    billed date default null, due date default null, tax bigint default null, seen uuid default null) returns text language plpgsql as $$
begin
  return pg_temp.err(format('select public.correct_invoice_values(%L, %L, %L, %L, %L, %L, %L, %L, %L)',
    pg_temp.task(n), coalesce(seen, pg_temp.shown(n)), vendor, number, billed, due, cur, total, tax));
end;
$$;
select pg_temp.waiting(n) from generate_series(20, 27) n;
select pg_temp.waiting(30, 'p'), pg_temp.waiting(31, 'a'), pg_temp.waiting(32, 'o'), pg_temp.waiting(33, 'm', null);

-- Who may.
select tests.act_as_anon();
select throws_ok($$select public.correct_invoice_values(null, null, null, null, null, null, null, null, null)$$, '42501', null, 'an anonymous caller cannot call it');
reset role; select tests.act_as(pg_temp.u('z'));
select is(pg_temp.correct(20, 25000), 'not_found', 'another organization''s task looks like a missing one');
select is(pg_temp.err($$select public.correct_invoice_values(gen_random_uuid(), null, 'x', null, null, null, null, null, null)$$), 'not_found', 'the same as an unknown id');
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.correct(20, 25000), 'forbidden', 'a member may not correct');
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.correct(20, 25000), 'no error', 'an approver may');
select is(pg_temp.correct(30, 25000), 'own_invoice', 'but not their own upload');
reset role; select tests.act_as(pg_temp.u('a'));
select is(pg_temp.correct(21, 25000), 'no error', 'an admin may');
select is(pg_temp.correct(31, 25000), 'own_invoice', 'but not their own upload');
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.correct(22, 25000), 'no error', 'an owner may');
select is(pg_temp.correct(32, 25000), 'no error', 'also their own upload, as they may approve it');
reset role;

-- What is stored: the reading stays, the correction is a row of its own.
select results_eq($$select recorded_by, total_minor, model from public.invoice_extractions where invoice_id = pg_temp.i(20) order by started_at$$,
  $$values ('workflow', 20000::bigint, 'fake'), ('person', 25000::bigint, null)$$, 'what was read is still there');
select results_eq($$select x.requested_by, x.status::text, x.vendor_name, x.currency, x.problems, f.recorded_by, x.confidence is null and x.overall_confidence is null
    from public.invoice_extractions x join public.invoice_extractions f on f.id = x.corrected_from where x.id = pg_temp.shown(20)$$,
  $$values (pg_temp.u('p'), 'succeeded', 'Acme', 'USD', '{}'::text[], 'workflow', true)$$, 'the task now shows the correction, which names the person and the reading');
select is(public.newest_result(pg_temp.i(20)), pg_temp.shown(20), 'and it is what the duplicate check and a later task see');
select results_eq($$select actor_type, actor_id, detail from public.audit_log where invoice_id = pg_temp.i(20) and event = 'values_corrected'$$,
  $$select 'user', pg_temp.u('p'), jsonb_build_object('extraction_id', pg_temp.shown(20), 'fields', jsonb_build_array('total_minor'))$$, 'the timeline has who, and which fields');
select is(public.counted_readings(pg_temp.i(20)), 1, 'a correction does not count as a reading of the invoice');
select is(public.readings_today(pg_temp.org(1)), 11, 'nor of the day');
select tests.act_as(pg_temp.u('m'));
select is((select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.i(20)), 2, 'every member sees both');
reset role; select tests.act_as(pg_temp.u('z'));
select is_empty($$select 1 from public.invoice_extractions where org_id = pg_temp.org(1)$$, 'another organization sees neither');
reset role;

-- On what: the values that were on the screen, while the task waits.
create temp table first_shown as select pg_temp.shown(23) as id;
grant select on first_shown to authenticated;
select tests.act_as(pg_temp.u('p'));
select is(pg_temp.correct(23, 20000), 'nothing_changed', 'the same values are no correction');
select is(pg_temp.correct(23, 30000, 'EUR', '  Acme Ltd ', 'A-7', '2026-12-01', '2026-12-31', 5000), 'no error', 'every value can be corrected at once');
select results_eq($$select vendor_name, invoice_number, invoice_date, due_date, currency, total_minor, tax_minor from public.invoice_extractions where id = pg_temp.shown(23)$$,
  $$values ('Acme Ltd', 'A-7', '2026-12-01'::date, '2026-12-31'::date, 'EUR', 30000::bigint, 5000::bigint)$$, 'and is stored without the spaces around it');
select is(pg_temp.correct(23, 1, seen => (select id from first_shown)), 'stale_extraction', 'a page from before that correction is out of date');
select is(pg_temp.err(format('select public.correct_invoice_values(%L, null, %L, null, null, null, null, null, null)', pg_temp.task(23), 'x')), 'stale_extraction', 'leaving the reading out does not get around it');
select is(pg_temp.correct(33, 4200), 'no error', 'an invoice that could not be read can be filled in');
select is(pg_temp.correct(33, null, null, null), 'no error', 'and a value can be taken away again');

-- Which values.
select is(pg_temp.correct(24, -1), 'invalid_values', 'no negative total');
select is(pg_temp.correct(24, 1000000000000001), 'invalid_values', 'nor one without end');
select is(pg_temp.correct(24, 20000, tax => -1), 'invalid_values', 'no negative tax');
select is(pg_temp.correct(24, 20000, tax => 20001), 'invalid_values', 'no more tax than the total');
select is(pg_temp.correct(24, 20000, cur => null), 'invalid_values', 'no amount without a currency');
select is(pg_temp.correct(24, 20000, cur => 'usd'), 'invalid_values', 'a currency is three capitals');
select is(pg_temp.correct(24, 20000, vendor => repeat('x', 201)), 'invalid_values', 'a vendor has at most 200 characters');
select is(pg_temp.correct(24, 20000, number => repeat('x', 101)), 'invalid_values', 'and a number 100');
select is(pg_temp.correct(24, 20000, billed => '1989-12-31'), 'invalid_values', 'no date before 1990');
select is(pg_temp.correct(24, 20000, due => ((now() at time zone 'utc') + interval '2 years 1 day')::date), 'invalid_values', 'nor one more than two years ahead');
select is(pg_temp.correct(24, 20000, billed => '2026-12-02', due => '2026-12-01'), 'invalid_values', 'nothing is due before its date');
select is(pg_temp.correct(24, 0, tax => 0), 'no error', 'zero is a value');

-- At most ten times an invoice.
select is((select string_agg(pg_temp.correct(25, 100 + g), ',' order by g) from generate_series(1, 10) g), repeat('no error,', 9) || 'no error', 'ten corrections are accepted');
select is(pg_temp.correct(25, 999), 'correction_limit', 'the eleventh is not');

-- Another reading: refused, and one that was under way does not take the correction's place.
select is(pg_temp.err(format('select public.request_reextraction(%L)', pg_temp.i(20))), 'values_corrected', 'a corrected invoice is not read again');
select is(pg_temp.err(format('select public.request_reextraction(%L)', pg_temp.i(26))), 'no error', 'one that is not corrected is');
reset role;
create temp table late as select pg_temp.begin_reading(26, 'again') as id;
select tests.act_as(pg_temp.u('p'));
select is(pg_temp.correct(26, 26000), 'no error', 'corrected while it is being read again');
reset role;
select lives_ok($$select pg_temp.record(26, (select id from late), 99000)$$, 'the reading is still recorded');
select is((select total_minor from public.invoice_extractions where id = pg_temp.shown(26)), 26000::bigint, 'but the correction stands');
select is(public.newest_result(pg_temp.i(26)), pg_temp.shown(26), 'everywhere');
select throws_ok($$select pg_temp.begin_reading(26, 'third')$$, 'P0001', 'not_active', 'and a request that arrives late starts no reading');

-- The decision is about the corrected values.
select tests.act_as(pg_temp.u('a'));
select is(pg_temp.err(format('select public.decide_approval(%L, %L, null, (select corrected_from from public.invoice_extractions where id = %L))', pg_temp.task(20), 'approved', pg_temp.shown(20))),
  'stale_extraction', 'a decision on what was read is out of date');
select is(pg_temp.err(format('select public.decide_approval(%L, %L, null, %L)', pg_temp.task(20), 'approved', pg_temp.shown(20))), 'no error', 'one on the correction counts');
select is(pg_temp.correct(20, 1), 'already_decided', 'after which nothing can be corrected');
reset role;
select lives_ok($$select public.wf_ledger(pg_temp.run(20), pg_temp.i(20), 'post')$$, 'the workflow carries it out');
select results_eq($$select kind, amount_minor from public.ledger_entries where run_id = pg_temp.run(20) order by kind$$, $$values ('hold', 20000::bigint), ('post', 25000::bigint)$$,
  'with the corrected amount');

-- A correction never leads to an automatic approval.
select pg_temp.started(40, 4, 'z');
insert into public.invoice_extractions (org_id, invoice_id, requested_by, recorded_by, status, finished_at, vendor_name, currency, total_minor, problems)
values (pg_temp.org(4), pg_temp.i(40), pg_temp.u('z'), 'person', 'succeeded', now(), 'Acme', 'EUR', 1, '{}');
select is(pg_temp.verdict(40), 'needs_human:extraction_failed', 'the rules do not see a correction');

-- The same bill scanned twice: compared with the corrected values and with what was read.
select pg_temp.waiting(n) from generate_series(50, 51) n;
select tests.act_as(pg_temp.u('p'));
select is(pg_temp.correct(50, 30000, number => 'B-1'), 'no error', 'a first scan, read without its number and with a wrong total, is corrected');
reset role;
create function pg_temp.scanned(n int, number text, total bigint) returns text language plpgsql as $$
begin
  perform pg_temp.started(n, 1, 'm');
  perform public.wf_record_extraction(pg_temp.run(n), pg_temp.i(n), pg_temp.begin_reading(n, 'first'), 'Acme', number, null, null, 'USD', total, null,
    '{"vendor_name": 0.99, "invoice_number": 0.99, "total_minor": 0.99, "currency": 0.99}', 0.99, '{}', 'fake', 'v1', 'fake', 1, 1, 1, false);
  return pg_temp.verdict(n);
end;
$$;
select is(pg_temp.scanned(52, 'B-1', 30000), 'needs_human:auto_disabled,above_limit,possible_duplicate', 'a second scan that is read correctly is a duplicate');
select is(pg_temp.scanned(53, 'C-8', 800), 'needs_human:auto_disabled,above_limit', 'another bill is not');
select public.wf_ledger(pg_temp.run(53), pg_temp.i(53), 'hold'), public.wf_create_task(pg_temp.run(53), pg_temp.i(53));
select tests.act_as(pg_temp.u('p'));
select is(pg_temp.correct(53, 300, number => 'C-3'), 'no error', 'its misread number and total are corrected');
reset role;
select is(pg_temp.scanned(54, 'C-8', 800), 'needs_human:auto_disabled,above_limit,possible_duplicate', 'a second scan with the same mistake is a duplicate too');

-- The table says so too.
select throws_ok($$update public.invoice_extractions set confidence = '{"total_minor": 1}' where id = pg_temp.shown(20)$$, '23514', null, 'a correction has no confidence');
select throws_ok($$update public.invoice_extractions set model = 'fake' where id = pg_temp.shown(20)$$, '23514', null, 'and no model');
select throws_ok($$update public.invoice_extractions set corrected_from = id where invoice_id = pg_temp.i(27)$$, '23514', null, 'a reading is made from nothing');
select throws_ok($$update public.invoice_extractions set model = null where invoice_id = pg_temp.i(27)$$, '23514', null, 'and still needs its model');

-- Who can call what.
select is_empty($$select p.proname, r from pg_proc p, unnest(array['anon', 'authenticated', 'service_role']) r
  where p.pronamespace = 'public'::regnamespace and p.proname in ('counted_readings', 'readings_today', 'is_correction') and has_function_privilege(r, p.oid, 'execute')$$,
  'no client can call the helpers');
select results_eq($$select has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'), p.prosecdef, p.proconfig @> array['search_path=""']
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'correct_invoice_values'$$,
  $$values (false, true, true, true)$$, 'people correct through one function: signed-in only, definer rights, fixed search path');

select * from finish();
rollback;
