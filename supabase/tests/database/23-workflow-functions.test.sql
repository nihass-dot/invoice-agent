-- Spec 004 T3: the worker's functions: who may call them, the outbox, readings, tasks and deadlines, the ledger, the end.
begin;
select plan(142);

-- People: o owner, p approver, m member (uploads); z owner of another organization
create function pg_temp.u(who text) returns uuid language sql immutable as $$
  select ('2300a0a0-0000-0000-0000-' || lpad(to_hex(ascii(who)), 12, '0'))::uuid;
$$;
create function pg_temp.org(n int default 1) returns uuid language sql immutable as $$
  select ('2300b0b0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$
  select ('2300c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
select tests.create_user(pg_temp.u(w), w || '-wf@example.com') from unnest(array['o', 'p', 'm', 'z']) w;
insert into public.organizations (id, name, slug, created_by)
select pg_temp.org(n), 'Workflow ' || n, 'workflow-' || n, pg_temp.u(case n when 1 then 'o' else 'z' end) from generate_series(1, 4) n;
insert into public.memberships (org_id, user_id, role) values
  (pg_temp.org(1), pg_temp.u('o'), 'owner'), (pg_temp.org(1), pg_temp.u('p'), 'approver'), (pg_temp.org(1), pg_temp.u('m'), 'member'), (pg_temp.org(2), pg_temp.u('z'), 'owner');
insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor, auto_approve_daily_max_minor, sla_hours) values (pg_temp.org(1), true, 10000, 1000000, 10);
-- Rows of anything else in this database must not be claimed here.
update public.workflow_outbox set delivered_at = now() where delivered_at is null;

create function pg_temp.queued(n int, o int default 1) returns uuid language plpgsql as $$
begin
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(o), pg_temp.u(case o when 1 then 'm' else 'z' end), 'file.pdf', 'application/pdf', 1000, encode(sha256(convert_to('wf' || n, 'UTF8')), 'hex'), 'uploaded', now());
  return public.enqueue_approval_run(pg_temp.i(n));
end;
$$;
create function pg_temp.r(n int) returns uuid language sql stable as $$
  select id from public.approval_runs where invoice_id = pg_temp.i($1) order by approval_runs.n desc limit 1;
$$;
create function pg_temp.started(n int, o int default 1) returns void language sql as $$
  select pg_temp.queued(n, o); select public.wf_start_run(pg_temp.r(n), pg_temp.i(n));
$$;
-- A new step each time, unless one is named.
create sequence pg_temp.steps;
create function pg_temp.begin_reading(n int, step text default null) returns uuid language sql as $$
  select extraction_id from public.wf_start_extraction(pg_temp.r(n), pg_temp.i(n), coalesce(step, 'step:' || nextval('pg_temp.steps')));
$$;
create function pg_temp.record(n int, x uuid, total bigint default 5000, cur text default 'USD', conf jsonb default '{"vendor_name": 0.99, "currency": 0.99, "total_minor": 0.99}', problems text[] default '{}') returns void language sql as $$
  select public.wf_record_extraction(pg_temp.r(n), pg_temp.i(n), x, 'Acme', null, null, null, cur, total, null, conf, 0.97, problems, 'fake', 'v1', 'fake', 1, 1, 1, false);
$$;
-- A whole reading, `age` old so that a later one is newer (time stands still inside a test).
create function pg_temp.read(n int, total bigint default 5000, cur text default 'USD', age interval default '1 minute') returns uuid language plpgsql as $$
declare x uuid := pg_temp.begin_reading(n);
begin
  perform pg_temp.record(n, x, total, cur);
  update public.invoice_extractions set started_at = now() - age where id = x;
  return x;
end;
$$;
create function pg_temp.judge(n int) returns text language sql as $$ select decision from public.wf_evaluate_rules(pg_temp.r(n), pg_temp.i(n)) $$;
create function pg_temp.ledger(n int, k text) returns uuid language sql as $$ select public.wf_ledger(pg_temp.r(n), pg_temp.i(n), k) $$;
create function pg_temp.finish(n int, ending text, why text default null) returns text language sql as $$ select public.wf_finalize(pg_temp.r(n), pg_temp.i(n), ending, why) $$;
-- An invoice waiting for a person: read, judged, held, task made. 20000 is over the limit.
create function pg_temp.waiting(n int, total bigint default 20000, cur text default 'USD') returns void language sql as $$
  select pg_temp.started(n); select pg_temp.read(n, total, cur, '10 minutes'); select pg_temp.judge(n); select pg_temp.ledger(n, 'hold');
  select public.wf_create_task(pg_temp.r(n), pg_temp.i(n));
$$;
create function pg_temp.auto(n int) returns void language sql as $$
  select pg_temp.started(n); select pg_temp.read(n); select pg_temp.judge(n); select pg_temp.ledger(n, 'hold');
$$;
create function pg_temp.t(n int) returns public.approval_tasks language sql stable as $$ select * from public.approval_tasks where run_id = pg_temp.r(n) $$;
-- As the approver, then back.
create function pg_temp.decide(n int, what text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('p'), 'role', 'authenticated')::text, true);
  perform public.decide_approval((pg_temp.t(n)).id, what, 'Because', (pg_temp.t(n)).extraction_id);
  perform set_config('request.jwt.claims', '', true);
end;
$$;
-- Moves a task's clock back: `share` is how much of its time until due has passed.
create function pg_temp.age(n int, share numeric) returns void language sql as $$
  update public.approval_tasks set created_at = now() - share * interval '10 hours', due_at = now() + (1 - share) * interval '10 hours', expires_at = now() + (3 - share) * interval '10 hours' where run_id = pg_temp.r(n);
$$;
-- What an invoice has in the books: the post, or else the hold, minus the release.
create function pg_temp.balance(n int) returns bigint language sql stable as $$
  select coalesce(sum(amount_minor) filter (where kind = 'post'), sum(amount_minor) filter (where kind = 'hold'), 0)::bigint - coalesce(sum(amount_minor) filter (where kind = 'release'), 0)::bigint
    from public.ledger_entries where run_id = pg_temp.r(n);
$$;
create function pg_temp.events(n int) returns text language sql stable as $$
  select string_agg(event, ' ' order by id) from public.audit_log where run_id = pg_temp.r(n);
$$;
create function pg_temp.st(n int) returns text language sql stable as $$
  select i.status || '/' || r.status || '/' || coalesce(r.outcome, '-') || '/' || coalesce(r.reason, '-') from public.invoices i join public.approval_runs r on r.id = pg_temp.r($1) where i.id = pg_temp.i($1);
$$;
create function pg_temp.err(q text) returns text language plpgsql as $$
begin
  execute q;
  return 'no error';
exception when others then return sqlerrm;
end;
$$;

-- Who may call them --------------------------------------------------------------------------------------------------
select set_eq($$select proname::text from pg_proc where pronamespace = 'public'::regnamespace and proname ~ '^wf_'$$,
  array['wf_claim_outbox', 'wf_mark_delivered', 'wf_start_run', 'wf_run_state', 'wf_start_extraction', 'wf_record_extraction', 'wf_fail_extraction', 'wf_evaluate_rules',
        'wf_create_task', 'wf_escalate', 'wf_expire', 'wf_ledger', 'wf_finalize', 'wf_note', 'wf_active_runs', 'wf_claim_reminders', 'wf_mark_reminder'], 'the worker has these functions and no others');
select is_empty($$select p.proname, r from pg_proc p, unnest(array['anon', 'authenticated']) r where p.pronamespace = 'public'::regnamespace
    and (p.proname ~ '^wf_' or p.proname in ('lock_approval_run', 'newest_result', 'write_ledger_entry', 'note_failed_readings')) and has_function_privilege(r, p.oid, 'execute')$$, 'nobody signed in, or signed out, can call any of them');
select is_empty($$select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^wf_' and not has_function_privilege('service_role', p.oid, 'execute')$$, 'the service role can');
select is_empty($$select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('lock_approval_run', 'newest_result', 'write_ledger_entry', 'note_failed_readings') and has_function_privilege('service_role', p.oid, 'execute')$$, 'but not the helpers behind them');
select is_empty($$select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname ~ '^wf_' or p.proname in ('lock_approval_run', 'newest_result', 'write_ledger_entry', 'note_failed_readings')) and (not p.prosecdef or p.proconfig is distinct from array['search_path=""'])$$,
  'all of them run as their owner with an empty search path');

-- The outbox -------------------------------------------------------------------------------------------------------------
select pg_temp.queued(1), pg_temp.queued(2);
update public.workflow_outbox set created_at = now() - interval '1 minute' where invoice_id = pg_temp.i(1);
create temp table got as select * from public.wf_claim_outbox(1);
select results_eq('select kind, org_id, run_id, invoice_id, workflow_id, decision_id, attempts from got',
  $$values ('start_run', pg_temp.org(1), pg_temp.r(1), pg_temp.i(1), 'approve-invoice:' || pg_temp.i(1) || ':1', null::uuid, 1)$$, 'the oldest work comes first, with all the ids it needs');
select is((select array_agg(invoice_id) from public.wf_claim_outbox()), array[pg_temp.i(2)], 'what is lent out is not lent twice');
select is_empty('select * from public.wf_claim_outbox()', 'then nothing is left');
update public.workflow_outbox set available_at = now() - interval '1 second' where invoice_id = pg_temp.i(1);
select results_eq('select invoice_id, attempts from public.wf_claim_outbox()', $$values (pg_temp.i(1), 2)$$, 'work whose relay died comes back');
select is((select available_at - now() from public.workflow_outbox where invoice_id = pg_temp.i(1)), interval '1 minute', 'after a minute');
select public.wf_mark_delivered((select outbox_id from got), 'engine_unavailable');
select results_eq($$select delivered_at, last_error_code, available_at - now() from public.workflow_outbox where invoice_id = pg_temp.i(1)$$, $$values (null::timestamptz, 'engine_unavailable', interval '4 seconds')$$, 'a failed delivery is tried again, later each time');
update public.workflow_outbox set attempts = 40 where invoice_id = pg_temp.i(1);
select public.wf_mark_delivered((select outbox_id from got), 'engine_unavailable');
select is((select available_at - now() from public.workflow_outbox where invoice_id = pg_temp.i(1)), interval '5 minutes', 'but never more than 5 minutes later');
update public.workflow_outbox set available_at = now() where invoice_id = pg_temp.i(1);
select public.wf_mark_delivered((select outbox_id from got));
select is_empty('select * from public.wf_claim_outbox()', 'delivered work does not come back');
select public.wf_mark_delivered((select outbox_id from got), 'too_late');
select results_eq($$select delivered_at is not null, last_error_code from public.workflow_outbox where invoice_id = pg_temp.i(1)$$, $$values (true, 'engine_unavailable')$$, 'and a late failure does not undo the delivery');
select pg_temp.queued(19);
select public.wf_finalize(pg_temp.r(19), pg_temp.i(19), 'failed', 'internal_error');
select is_empty('select * from public.wf_claim_outbox()', 'work for a run that is over is not handed out');
select is((select last_error_code from public.workflow_outbox where invoice_id = pg_temp.i(19)), 'run_finished', 'but closed, so it is not tried for ever');
select throws_ok($$select public.wf_mark_delivered(gen_random_uuid())$$, 'not_found', 'an unknown piece of work');
select throws_ok($$select public.wf_mark_delivered((select outbox_id from got), 'Some text from outside')$$, 'invalid_error_code', 'only fixed words are kept as an error');
select is_empty($$select b from unnest(array[0, 51, null]) b where pg_temp.err(format('select * from public.wf_claim_outbox(%L)', b)) <> 'invalid_batch'$$, 'between 1 and 50 at a time');

-- Rule 21: 40 starts per organization and day. Organization 3 has started 39 today and 5 yesterday, and has 3 waiting.
insert into public.invoices (id, org_id, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
select pg_temp.i(n), pg_temp.org(3), 'f.pdf', 'application/pdf', 1000, encode(sha256(convert_to('many' || n, 'UTF8')), 'hex'), 'uploaded', now() from (select generate_series(3001, 3039) union all select generate_series(3100, 3107)) g(n);
select count(public.enqueue_approval_run(pg_temp.i(n))) from (select generate_series(3001, 3039) union all select generate_series(3100, 3107)) g(n);
update public.workflow_outbox o set first_claimed_at = date_trunc('day', now() at time zone 'utc') at time zone 'utc' - case when right(o.invoice_id::text, 4)::int > 3099 then interval '1 second' else interval '0' end,
       delivered_at = date_trunc('day', now() at time zone 'utc') at time zone 'utc' - case when right(o.invoice_id::text, 4)::int > 3099 then interval '1 second' else interval '0' end
 where o.org_id = pg_temp.org(3) and right(o.invoice_id::text, 4)::int <= 3104;
update public.workflow_outbox o set created_at = now() - (3200 - right(o.invoice_id::text, 4)::int) * interval '1 second' where o.org_id = pg_temp.org(3);
select pg_temp.queued(4, 4);
select set_eq('select invoice_id from public.wf_claim_outbox(50)', array[pg_temp.i(3105), pg_temp.i(4)], 'the 40th start of the day goes out, the 41st waits, and other organizations are not held up');
select is_empty('select * from public.wf_claim_outbox(50)', 'and still waits on the next try');
update public.workflow_outbox set available_at = now() where invoice_id = pg_temp.i(3105);
select set_eq('select invoice_id from public.wf_claim_outbox(50)', array[pg_temp.i(3105)], 'trying a start again does not count as another');
update public.workflow_outbox set first_claimed_at = first_claimed_at - interval '1 day', delivered_at = null, available_at = now() + interval '1 minute' where org_id = pg_temp.org(3) and first_claimed_at is not null;
select is_empty('select * from public.wf_claim_outbox(50)', 'after a day without the engine, yesterday''s starts still being tried count for today');
update public.workflow_outbox set delivered_at = first_claimed_at where org_id = pg_temp.org(3) and first_claimed_at is not null;
select set_eq('select invoice_id from public.wf_claim_outbox(50)', array[pg_temp.i(3106), pg_temp.i(3107)], 'the next day they go out');
insert into public.workflow_outbox (org_id, run_id, invoice_id, kind, payload, dedupe_key) values (pg_temp.org(3), pg_temp.r(3001), pg_temp.i(3001), 'signal_decision', jsonb_build_object('decision_id', pg_temp.i(9)), 'wf-test-signal');
update public.workflow_outbox set first_claimed_at = now() where org_id = pg_temp.org(3) and kind = 'start_run';
select results_eq('select kind, decision_id from public.wf_claim_outbox(50)', $$values ('signal_decision', pg_temp.i(9))$$, 'a decision is never held back by the limit');

-- Starting -------------------------------------------------------------------------------------------------------------------
select is(pg_temp.err($$select public.wf_start_extraction(pg_temp.r(1), pg_temp.i(1), 'first:1')$$), 'not_active', 'nothing is read before the run has started');
select results_eq($$select * from public.wf_start_run(pg_temp.r(1), pg_temp.i(1))$$, $$values ('running'::public.approval_run_status, 36000)$$, 'the run starts, and says how long a person will have');
select results_eq($$select * from public.wf_start_run(pg_temp.r(1), pg_temp.i(1))$$, $$values ('running'::public.approval_run_status, 36000)$$, 'starting again changes nothing');
select is(pg_temp.events(1), 'run_queued run_started', 'and is not on the timeline twice');

-- A run and somebody else's invoice --------------------------------------------------------------------------------------------
select pg_temp.started(5, 2);
select is_empty(
  $$select f from unnest(array['wf_start_run(%L, %L)', 'wf_run_state(%L, %L)', 'wf_start_extraction(%L, %L, ''first:1'')', 'wf_evaluate_rules(%L, %L)', 'wf_create_task(%L, %L)', 'wf_escalate(%L, %L)', 'wf_expire(%L, %L)',
      'wf_ledger(%L, %L, ''hold'')', 'wf_finalize(%L, %L, ''failed'', ''internal_error'')', 'wf_note(%L, %L, ''due_soon'')', 'wf_fail_extraction(%L, %L, gen_random_uuid(), ''timed_out'')',
      'wf_record_extraction(%L, %L, gen_random_uuid(), null, null, null, null, null, null, null, null, null, null, ''f'', ''v'', ''f'', 1, 1, 1, false)']) f
     where pg_temp.err(format('select * from public.' || f, pg_temp.r(1), pg_temp.i(5))) <> 'not_found'
        or pg_temp.err(format('select * from public.' || f, gen_random_uuid(), pg_temp.i(1))) <> 'not_found'$$,
  'every function refuses a run with another organization''s invoice, and an unknown run');

-- Readings ----------------------------------------------------------------------------------------------------------------------
create temp table x (n int, id uuid);
insert into x values (1, pg_temp.begin_reading(1, 'first:1'));
select results_eq($$select status::text, recorded_by, requested_by from public.invoice_extractions where id = (select id from x where n = 1)$$, $$values ('running', 'workflow', null::uuid)$$, 'the reading is marked as the workflow''s, and nobody''s');
select results_eq($$select * from public.wf_start_extraction(pg_temp.r(1), pg_temp.i(1), 'first:1')$$,
  $$select x.id, 'running'::public.extraction_status, i.org_id, i.content_sha256, i.content_type, i.size_bytes, i.org_id || '/' || i.id from x, public.invoices i where x.n = 1 and i.id = pg_temp.i(1)$$, 'asking again gives the same reading, and the facts to check the file with');
select is(pg_temp.events(1), 'run_queued run_started extraction_started', 'and one entry');
select is(pg_temp.err($$select pg_temp.begin_reading(1, 'first:2')$$), 'run_in_progress', 'another step waits for it');
select is_empty($$select s from unnest(array[null, '', 'Some text', '-']) s where pg_temp.err(format('select * from public.wf_start_extraction(pg_temp.r(1), pg_temp.i(1), %L)', s)) <> 'invalid_attempt'$$, 'a step has a plain name');
select is(pg_temp.err($$select pg_temp.record(5, (select id from x where n = 1))$$), 'not_found', 'another run cannot write into it');
select is(pg_temp.err($$select public.wf_fail_extraction(pg_temp.r(5), pg_temp.i(5), (select id from x where n = 1), 'timed_out')$$), 'not_found', 'or fail it');
select is(pg_temp.err($$select pg_temp.record(1, (select id from x where n = 1), conf => '{"vendor_name": 0.99}')$$), 'invalid_result', 'a value without a confidence is refused');
select is(pg_temp.err($$select pg_temp.record(1, (select id from x where n = 1), cur => 'usd')$$), 'invalid_result', 'so is what the table would refuse');
select is(pg_temp.err($$select public.wf_fail_extraction(pg_temp.r(1), pg_temp.i(1), (select id from x where n = 1), 'whatever')$$), 'invalid_error_code', 'a failure has a known code');
select pg_temp.record(1, (select id from x where n = 1));
select pg_temp.record(1, (select id from x where n = 1), total => 1);
select results_eq($$select status::text, total_minor, overall_confidence from public.invoice_extractions where id = (select id from x where n = 1)$$, $$values ('succeeded', 5000::bigint, 0.970)$$, 'the result is stored once: a second answer changes nothing');
select is(pg_temp.events(1), 'run_queued run_started extraction_started extraction_finished', 'and one entry says so');
select results_eq($$select extraction_id, extraction_status::text from public.wf_start_extraction(pg_temp.r(1), pg_temp.i(1), 'first:1')$$, $$select id, 'succeeded' from x where n = 1$$, 'a step repeated after its result was saved gets that reading back');
select is((select count(*)::int from public.invoice_extractions where invoice_id = pg_temp.i(1)), 1, 'and does not read again');
select is(pg_temp.err($$select public.wf_fail_extraction(pg_temp.r(1), pg_temp.i(1), (select id from x where n = 1), 'timed_out')$$), 'already_finished', 'a finished reading cannot fail any more');

select pg_temp.started(6);
insert into x values (6, pg_temp.begin_reading(6));
select public.wf_fail_extraction(pg_temp.r(6), pg_temp.i(6), (select id from x where n = 6), 'invalid_answer', E'odd\u202Eanswer');
select public.wf_fail_extraction(pg_temp.r(6), pg_temp.i(6), (select id from x where n = 6), 'timed_out');
select results_eq($$select status::text, error_code, error_detail from public.invoice_extractions where id = (select id from x where n = 6)$$, $$values ('failed', 'invalid_answer', 'oddanswer')$$, 'a failure is stored once, its detail cleaned');
select is((select string_agg(detail ->> 'code', ' ') from public.audit_log where run_id = pg_temp.r(6) and event = 'extraction_failed'), 'invalid_answer', 'with its code on the timeline, once');
select is(pg_temp.err($$select pg_temp.record(6, (select id from x where n = 6))$$), 'already_finished', 'a failed reading takes no result');

-- A reading that hung for more than 5 minutes
insert into x values (60, pg_temp.begin_reading(6));
update public.invoice_extractions set started_at = now() - interval '6 minutes' where id = (select id from x where n = 60);
select is(pg_temp.err($$select pg_temp.record(6, (select id from x where n = 60))$$), 'already_finished', 'after 5 minutes a result comes too late');
select isnt(pg_temp.begin_reading(6), (select id from x where n = 60), 'and the next try is a new reading');
select is((select error_code || ' ' || (finished_at - started_at) from public.invoice_extractions where id = (select id from x where n = 60)), 'timed_out 00:05:00', 'the old one timed out');
select is((select string_agg(detail ->> 'code', ' ' order by id) from public.audit_log where run_id = pg_temp.r(6) and event = 'extraction_failed'), 'invalid_answer timed_out', 'which the timeline shows');

-- The same, when somebody else's call was the one to notice
select pg_temp.started(9);
insert into x values (9, pg_temp.begin_reading(9));
update public.invoice_extractions set started_at = now() - interval '6 minutes' where id = (select id from x where n = 9);
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('m'), 'role', 'authenticated')::text, true);
select count(*) from public.list_extractions(pg_temp.i(9));
select set_config('request.jwt.claims', '', true);
select public.wf_fail_extraction(pg_temp.r(9), pg_temp.i(9), (select id from x where n = 9), 'invalid_answer');
select is((select string_agg(detail ->> 'code', ' ') from public.audit_log where run_id = pg_temp.r(9) and event = 'extraction_failed'), 'timed_out', 'a time-out noticed by a member''s page is on the timeline too, once');

-- The limits of spec 003
update public.invoice_extractions set status = 'failed', error_code = 'invalid_answer', finished_at = now() where invoice_id = pg_temp.i(6) and status = 'running';
select is(pg_temp.err($$select pg_temp.begin_reading(6)$$), 'invoice_run_limit', 'three readings per invoice, for the workflow too');
update public.invoice_extractions set error_code = 'provider_unavailable' where id = (select id from x where n = 6);
select is(pg_temp.err($$select pg_temp.begin_reading(6)$$), 'no error', 'one that failed because the provider was down does not count');
select pg_temp.started(7);
insert into public.invoice_extractions (org_id, invoice_id, requested_by, status) values (pg_temp.org(1), pg_temp.i(7), pg_temp.u('m'), 'running');
select is(pg_temp.err($$select pg_temp.begin_reading(7)$$), 'run_in_progress', 'a member''s reading in progress is left to finish');
select is(pg_temp.err($$select pg_temp.record(7, (select id from public.invoice_extractions where invoice_id = pg_temp.i(7)))$$), 'not_found', 'and never written into');
select pg_temp.started(8, 2);
insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, error_code) select pg_temp.org(2), pg_temp.i(5), 'failed', now(), 'provider_quota' from generate_series(1, 49);
select is(pg_temp.err($$select pg_temp.begin_reading(8)$$), 'no error', 'the 50th reading of the day');
select public.wf_fail_extraction(pg_temp.r(8), pg_temp.i(8), (select id from public.invoice_extractions where invoice_id = pg_temp.i(8)), 'provider_quota');
select is(pg_temp.err($$select pg_temp.begin_reading(8)$$), 'daily_limit', 'the 51st waits for tomorrow');

-- An automatic approval ------------------------------------------------------------------------------------------------------------
select is(pg_temp.err($$select pg_temp.ledger(1, 'hold')$$), 'not_decided', 'nothing is reserved before the rules have decided');
select is(pg_temp.err($$select pg_temp.finish(1, 'approved')$$), 'not_decided', 'or approved');
select is(pg_temp.judge(1), 'auto_approve', 'the rules approve it');
select is(pg_temp.err($$select pg_temp.begin_reading(1)$$), 'not_active', 'after that it is not read again, so the figures cannot change');
select is(pg_temp.err($$select public.wf_create_task(pg_temp.r(1), pg_temp.i(1))$$), 'not_active', 'and no person is asked');
select is(pg_temp.err($$select pg_temp.finish(1, 'approved')$$), 'not_posted', 'it cannot end without its ledger entry');
select isnt(pg_temp.ledger(1, 'hold'), null, 'the total is reserved');
select is(pg_temp.ledger(1, 'hold'), (select id from public.ledger_entries where run_id = pg_temp.r(1)), 'once: again gives the same entry');
select isnt(pg_temp.ledger(1, 'post'), null, 'then posted');
select is(pg_temp.ledger(1, 'post'), (select id from public.ledger_entries where run_id = pg_temp.r(1) and kind = 'post'), 'once');
select is(pg_temp.finish(1, 'approved'), 'approved_auto', 'and approved, marked as automatic');
select is(pg_temp.finish(1, 'approved'), 'approved_auto', 'the same end again is fine');
select is(pg_temp.err($$select pg_temp.finish(1, 'failed', 'internal_error')$$), 'already_finished', 'another end is not');
select is(pg_temp.err($$select pg_temp.ledger(1, 'release')$$), 'already_finished', 'an approved invoice''s entry cannot be released afterwards');
select is(pg_temp.st(1), 'approved/completed/approved_auto/-', 'invoice and run agree');
select results_eq($$select kind, amount_minor, currency, idempotency_key from public.ledger_entries where run_id = pg_temp.r(1) order by kind$$,
  $$values ('hold', 5000::bigint, 'USD', 'invoice:' || pg_temp.i(1) || ':run:1:hold'), ('post', 5000::bigint, 'USD', 'invoice:' || pg_temp.i(1) || ':run:1:post')$$, 'two entries, each with its own key');
select is(pg_temp.events(1), 'run_queued run_started extraction_started extraction_finished rules_decided ledger_hold ledger_post run_finished', 'the timeline tells it in order');

-- A person approves -------------------------------------------------------------------------------------------------------------------
select pg_temp.started(10);
select pg_temp.read(10, 20000, 'USD', '10 minutes');
select is(pg_temp.judge(10), 'needs_human', 'over the limit: a person');
select is(pg_temp.err($$select pg_temp.begin_reading(10)$$), 'not_active', 'no reading between the rules and the task');
select isnt(pg_temp.ledger(10, 'hold'), null, 'its total is reserved');
select is(pg_temp.err($$select public.wf_create_task(pg_temp.r(10), pg_temp.i(10), 36001)$$), 'invalid_sla', 'the clock can be shortened for a test, never lengthened');
select is(pg_temp.err($$select public.wf_create_task(pg_temp.r(10), pg_temp.i(10), 0)$$), 'invalid_sla', 'and not to nothing');
select results_eq($$select due_soon_at - now(), due_at - now(), expires_at - now() from public.wf_create_task(pg_temp.r(10), pg_temp.i(10))$$, $$values (interval '5 hours', interval '10 hours', interval '30 hours')$$, 'due after the organization''s hours, expired after twice that again');
select results_eq($$select task_id, due_at - now() from public.wf_create_task(pg_temp.r(10), pg_temp.i(10), 60)$$, $$select (pg_temp.t(10)).id, interval '10 hours'$$, 'asking again gives the same task and the same clock');
select is(pg_temp.st(10), 'awaiting_approval/awaiting_human/-/-', 'the invoice waits');
select is((pg_temp.t(10)).extraction_id, (select id from public.invoice_extractions where invoice_id = pg_temp.i(10)), 'the task shows what was read');
select is(pg_temp.err($$select pg_temp.ledger(10, 'post')$$), 'not_approved', 'the worker cannot post what nobody approved');
select is(pg_temp.err($$select pg_temp.finish(10, 'approved')$$), 'not_decided', 'nor approve it');
select is(pg_temp.err($$select pg_temp.finish(10, 'rejected')$$), 'not_decided', 'nor reject it');
select is(pg_temp.err($$select pg_temp.finish(10, 'expired')$$), 'not_decided', 'nor call it expired');

-- Another reading while the person waits (rule 14)
create temp table seen as select (pg_temp.t(10)).*;
insert into x values (10, pg_temp.read(10, 21000, 'USD', '1 minute'));
select is((pg_temp.t(10)).extraction_id, (select id from x where n = 10), 'a newer reading replaces the one on the task');
select results_eq($$select (t).due_at, (t).expires_at from (select pg_temp.t(10) as t) s$$, 'select due_at, expires_at from seen', 'without moving its clock');
select throws_ok($$select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('p'), 'role', 'authenticated')::text, true), public.decide_approval(id, 'approved', null, extraction_id) from seen$$, 'stale_extraction', 'so a decision on the old figures is refused');
insert into x values (100, pg_temp.begin_reading(10));
select public.wf_fail_extraction(pg_temp.r(10), pg_temp.i(10), (select id from x where n = 100), 'provider_quota');
select is((pg_temp.t(10)).extraction_id, (select id from x where n = 10), 'a reading that fails leaves the last good one');
insert into x values (101, pg_temp.begin_reading(10));
select pg_temp.decide(10, 'approved');
select pg_temp.record(10, (select id from x where n = 101), 99999);
select is((pg_temp.t(10)).extraction_id, (select id from x where n = 10), 'a reading that ends after the decision does not change what was decided on');
select results_eq($$select run_status::text, outcome, rules_decision, task_id, task_status::text, decision_id, decision from public.wf_run_state(pg_temp.r(10), pg_temp.i(10))$$,
  $$select 'awaiting_human', null::text, 'needs_human', d.task_id, 'approved', d.id, 'approved' from public.approval_decisions d where d.invoice_id = pg_temp.i(10)$$, 'the worker reads the decision from the database');
select is(pg_temp.err($$select pg_temp.begin_reading(10)$$), 'not_active', 'decided: it is not read again');
select pg_temp.ledger(10, 'post');
select is(pg_temp.balance(10), 21000::bigint, 'what was approved is posted: not the first reading, not the last');
select is(pg_temp.err($$select pg_temp.finish(10, 'rejected')$$), 'not_decided', 'an approval cannot end as a rejection');
select is(pg_temp.finish(10, 'approved'), 'approved', 'it ends as approved, not as automatic');

-- The last step fails (rule 17)
select pg_temp.auto(11);
select pg_temp.ledger(11, 'post');
select pg_temp.ledger(11, 'release');
select pg_temp.ledger(11, 'release');
select is(pg_temp.balance(11), 0::bigint, 'releasing brings it back to zero, once');
select is(pg_temp.err($$select pg_temp.finish(11, 'approved')$$), 'not_posted', 'after which it cannot be approved');
select pg_temp.finish(11, 'failed', 'finalize_failed');
select is(pg_temp.st(11), 'needs_attention/needs_attention/failed/finalize_failed', 'it needs attention, and says why');
select is(pg_temp.events(11), 'run_queued run_started extraction_started extraction_finished rules_decided ledger_hold ledger_post ledger_release compensation run_failed', 'and the timeline shows the undo');

select pg_temp.waiting(18);
select pg_temp.read(18, 21000);
select pg_temp.decide(18, 'approved');
select pg_temp.ledger(18, 'post'), pg_temp.ledger(18, 'release');
select results_eq($$select kind, amount_minor from public.ledger_entries where run_id = pg_temp.r(18) order by kind$$, $$values ('hold', 20000::bigint), ('post', 21000::bigint), ('release', 21000::bigint)$$, 'when another reading changed the total, the undo gives back what was posted');

select pg_temp.auto(20);
select pg_temp.ledger(20, 'post');
select pg_temp.finish(20, 'failed', 'finalize_failed');
select is(pg_temp.balance(20), 0::bigint, 'a failed run releases what is posted by itself');
select is(pg_temp.events(20), pg_temp.events(11), 'with the same timeline');

select pg_temp.waiting(22);
select pg_temp.read(22, 21000);
select pg_temp.decide(22, 'approved');
select pg_temp.ledger(22, 'post');
select pg_temp.finish(22, 'failed', 'finalize_failed');
select is(pg_temp.balance(22), 0::bigint, 'also when another reading had changed the total');

-- A person rejects
select pg_temp.waiting(12);
select pg_temp.decide(12, 'rejected');
select is(pg_temp.err($$select pg_temp.ledger(12, 'post')$$) || ' ' || pg_temp.err($$select pg_temp.finish(12, 'approved')$$) || ' ' || pg_temp.err($$select pg_temp.finish(12, 'rejected')$$), 'not_approved not_decided ledger_open', 'a rejected invoice is not posted, not approved, and does not end while its total is reserved');
select pg_temp.ledger(12, 'release');
select is(pg_temp.err($$select pg_temp.ledger(12, 'post')$$), 'already_released', 'released money is not posted');
select is(pg_temp.err($$select pg_temp.finish(12, 'failed', 'internal_error')$$), 'already_decided', 'a rejection cannot end as a failure, which could be reopened');
select pg_temp.finish(12, 'rejected');
select is(pg_temp.st(12) || ' ' || pg_temp.balance(12), 'rejected/completed/rejected/- 0', 'rejected, with nothing left in the books');

-- Nobody answers (rule 13)
select pg_temp.waiting(13);
select is(pg_temp.err($$select public.wf_note(pg_temp.r(13), pg_temp.i(13), 'due_soon')$$) || ' ' || pg_temp.err($$select public.wf_escalate(pg_temp.r(13), pg_temp.i(13))$$) || ' ' || pg_temp.err($$select public.wf_expire(pg_temp.r(13), pg_temp.i(13))$$), 'not_due not_due not_due', 'nothing happens before its time');
select pg_temp.age(13, 0.5);
select public.wf_note(pg_temp.r(13), pg_temp.i(13), 'due_soon'), public.wf_note(pg_temp.r(13), pg_temp.i(13), 'due_soon');
select pg_temp.age(13, 1);
select is(public.wf_escalate(pg_temp.r(13), pg_temp.i(13)), 'pending', 'overdue: still waiting');
select public.wf_escalate(pg_temp.r(13), pg_temp.i(13));
select isnt((pg_temp.t(13)).escalated_at, null, 'and marked');
select pg_temp.age(13, 2.999);
select is(pg_temp.err($$select public.wf_expire(pg_temp.r(13), pg_temp.i(13))$$), 'not_due', 'a little too early to expire');
select pg_temp.age(13, 3);
select is(public.wf_expire(pg_temp.r(13), pg_temp.i(13)), 'expired', 'expired');
select is(public.wf_expire(pg_temp.r(13), pg_temp.i(13)), 'expired', 'once');
select pg_temp.ledger(13, 'release');
select pg_temp.finish(13, 'expired');
select is(pg_temp.st(13) || ' ' || pg_temp.balance(13), 'needs_attention/needs_attention/expired/expired 0', 'it needs attention: not approved, not rejected, nothing in the books');
select is(pg_temp.events(13), 'run_queued run_started extraction_started extraction_finished rules_decided ledger_hold task_created due_soon overdue expired ledger_release run_finished', 'each step once on the timeline');
select pg_temp.waiting(14);
select pg_temp.decide(14, 'approved');
select pg_temp.age(14, 5);
select is(public.wf_expire(pg_temp.r(14), pg_temp.i(14)) || ' ' || public.wf_escalate(pg_temp.r(14), pg_temp.i(14)), 'approved approved', 'a timer that fires after the decision changes nothing, and is told so');

-- No amount to reserve
select pg_temp.waiting(15, null), pg_temp.waiting(16, -500);
select is((select count(*)::int from public.ledger_entries where invoice_id in (pg_temp.i(15), pg_temp.i(16))), 0, 'a missing or negative total writes no entry');
select pg_temp.decide(16, 'rejected');
select is(pg_temp.ledger(16, 'release'), null, 'so there is nothing to release');
select is(pg_temp.finish(16, 'rejected'), 'rejected', 'and nothing in the way of the end');

-- A run that breaks down while a person is waited for
select pg_temp.waiting(17);
insert into x values (17, pg_temp.begin_reading(17));
select is(pg_temp.err($$select pg_temp.ledger(17, 'release')$$), 'not_decided', 'nothing is released while a person may still approve');
select pg_temp.finish(17, 'failed', 'internal_error');
select is((pg_temp.t(17)).status, 'expired', 'takes its task with it');
select is(pg_temp.balance(17), 0::bigint, 'and what was reserved');
select is((select error_code from public.invoice_extractions where id = (select id from x where n = 17)), 'internal_error', 'and a reading still running');
select is(pg_temp.err($$select pg_temp.record(17, (select id from x where n = 17))$$), 'already_finished', 'so its late result changes nothing');
select public.enqueue_approval_run(pg_temp.i(17), true);
select is(pg_temp.err($$select pg_temp.record(17, (select id from x where n = 17))$$), 'not_found', 'and does not reach the run after a reopening');
select is_empty($$select * from (values ('approved', 'internal_error'), ('failed', null), ('failed', 'Some text'), ('done', null), (null, null)) v(e, w) where pg_temp.err(format('select pg_temp.finish(17, %L, %L)', e, w)) not in ('invalid_reason', 'invalid_outcome')$$, 'only known endings and reasons');

-- Notes
select public.wf_note(pg_temp.r(15), pg_temp.i(15), 'extraction_failed', 'daily_limit'), public.wf_note(pg_temp.r(15), pg_temp.i(15), 'extraction_failed', 'daily_limit');
select is((select count(*)::int from public.audit_log where run_id = pg_temp.r(15) and detail ->> 'code' = 'daily_limit'), 1, 'a reading refused by a limit is noted, once');
select is_empty($$select * from (values ('rules_decided', null), ('decision_made', null), ('due_soon', 'daily_limit'), ('extraction_failed', null), ('extraction_failed', 'Some text'), (null, null)) v(e, c)
    where pg_temp.err(format('select public.wf_note(pg_temp.r(15), pg_temp.i(15), %L, %L)', e, c)) <> 'invalid_event'$$, 'the worker cannot write anything else into the timeline');

-- The locks that make two callers at once safe. (The races themselves need two sessions; this keeps the locks from going missing.)
create extension if not exists pgrowlocks with schema extensions;
create function pg_temp.locked(t text, which uuid) returns text language plpgsql as $$
declare m text;
begin
  execute format('select array_to_string(l.modes, %L) from extensions.pgrowlocks(%L) l join public.%I x on x.ctid = l.locked_row where x.id = %L', ',', 'public.' || t, t, which) into m;
  return m;
end;
$$;
select pg_temp.waiting(21);
-- A changed row starts without a lock of its own.
update public.approval_runs set reason = reason where id = pg_temp.r(21);
select unalike(pg_temp.locked('approval_runs', pg_temp.r(21)), '%For Update%', 'nothing holds the run');
select public.wf_start_run(pg_temp.r(21), pg_temp.i(21));
select alike(pg_temp.locked('approval_runs', pg_temp.r(21)), '%For Update%', 'every step holds its run, so a decision and a timer cannot both win');
select public.wf_start_run(pg_temp.r(4), pg_temp.i(4)); -- the first reading in organization 4
select unalike(pg_temp.locked('organizations', pg_temp.org(4)), '%For No Key Update%', 'nor an organization that reads nothing');
select pg_temp.begin_reading(4);
select alike(pg_temp.locked('organizations', pg_temp.org(4)), '%For No Key Update%', 'starting a reading holds the organization, so two cannot both be the 50th');
select isnt_empty($$select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted$$, 'claiming holds one lock for all relays, so two cannot both count 99 starts');

-- As the real caller
set local role service_role;
select lives_ok('select * from public.wf_claim_outbox(1)', 'the service role can do its work');
select throws_ok('select * from public.approval_runs', '42501', null, 'without reading the approval tables');
select throws_ok($$update public.invoices set status = 'approved'$$, '42501', null, 'or marking an invoice approved itself');
select throws_ok($$update public.invoice_extractions set total_minor = 1$$, '42501', null, 'or changing what was read');
select throws_ok($$insert into public.ledger_entries (org_id, invoice_id, run_id, kind, amount_minor, currency, idempotency_key) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'post', 1, 'USD', 'x')$$, '42501', null, 'or writing to the ledger itself');
reset role;

select * from finish();
rollback;
