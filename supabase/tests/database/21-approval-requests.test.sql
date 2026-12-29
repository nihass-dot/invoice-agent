-- Spec 004 T2: settings, starting a run, asking for another reading, reopening, the queue, the timeline, and an
-- invoice in its new statuses.
begin;
select plan(72);

-- People: o owner, a admin, p approver, q second approver, m member (uploads most invoices), z owner of another organization
create function pg_temp.u(who text) returns uuid language sql immutable as $$
  select ('2100a0a0-0000-0000-0000-' || lpad(to_hex(ascii(who)), 12, '0'))::uuid;
$$;
create function pg_temp.org(n int default 1) returns uuid language sql immutable as $$
  select ('2100b0b0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$
  select ('2100c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
select tests.create_user(pg_temp.u(w), w || '-req@example.com') from unnest(array['o', 'a', 'p', 'q', 'm', 'z']) w;
insert into public.organizations (id, name, slug, created_by) values
  (pg_temp.org(1), 'Approvals One', 'approvals-one-req', pg_temp.u('o')), (pg_temp.org(2), 'Approvals Two', 'approvals-two-req', pg_temp.u('z'));
insert into public.memberships (org_id, user_id, role) values
  (pg_temp.org(1), pg_temp.u('o'), 'owner'), (pg_temp.org(1), pg_temp.u('a'), 'admin'), (pg_temp.org(1), pg_temp.u('p'), 'approver'),
  (pg_temp.org(1), pg_temp.u('q'), 'approver'), (pg_temp.org(1), pg_temp.u('m'), 'member'), (pg_temp.org(2), pg_temp.u('z'), 'owner');

create function pg_temp.invoice(n int, uploader text default 'm', st text default 'uploaded', o int default 1) returns void language sql as $$
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(o), pg_temp.u(uploader), 'file-' || n || '.pdf', 'application/pdf', 1000,
          encode(sha256(convert_to('req' || n, 'UTF8')), 'hex'), st::public.invoice_status, case when st <> 'uploading' then now() end);
$$;
-- A finished reading by the workflow; a null total or currency stands for "not found".
create function pg_temp.reading(n int, total bigint default 12000, cur text default 'USD', age interval default '1 minute') returns uuid language sql as $$
  insert into public.invoice_extractions (org_id, invoice_id, requested_by, status, started_at, finished_at, vendor_name, total_minor, currency,
      confidence, overall_confidence, problems, model, prompt_version, provider, recorded_by)
  select v.org_id, v.id, null, 'succeeded', now() - age, now() - age, 'Vendor ' || n, total, cur, '{}', 0.95, '{}', 'fake', 'v1', 'fake', 'workflow'
    from public.invoices v where v.id = pg_temp.i(n)
  returning id;
$$;
-- What the workflow will do (task T3): start the run and put the invoice in front of a person.
create function pg_temp.wait_for_person(n int, reading uuid, due interval default '48 hours') returns uuid language plpgsql as $$
declare r uuid := public.enqueue_approval_run(pg_temp.i(n)); t uuid;
begin
  update public.approval_runs set status = 'awaiting_human', started_at = now() where id = r;
  update public.invoices set status = 'awaiting_approval' where id = pg_temp.i(n);
  insert into public.approval_tasks (org_id, run_id, invoice_id, extraction_id, created_at, due_at, expires_at)
  select org_id, r, id, reading, now() - interval '100 days', now() + due, now() + due + interval '96 hours' from public.invoices where id = pg_temp.i(n)
  returning id into t;
  return t;
end;
$$;
create function pg_temp.finish(n int, st text) returns void language plpgsql as $$
begin
  update public.approval_runs set status = 'needs_attention', finished_at = now(), outcome = 'expired', reason = 'expired'
   where invoice_id = pg_temp.i($1) and finished_at is null;
  update public.approval_tasks set status = 'expired' where invoice_id = pg_temp.i($1) and status = 'pending';
  update public.invoices set status = st::public.invoice_status where id = pg_temp.i($1);
end;
$$;
create function pg_temp.err(q text) returns text language plpgsql as $$
declare m text; d text;
begin
  execute q;
  return 'no error';
exception when others then
  get stacked diagnostics m = message_text, d = pg_exception_detail;
  return m || case when m = 'already_decided' and d <> '' then ':' || d else '' end;
end;
$$;
create temp table task (n int primary key, id uuid, reading uuid);
grant select on task to authenticated;

create function pg_temp.err_with_detail(q text) returns text language plpgsql as $$
declare m text; d text;
begin
  execute q;
  return 'no error';
exception when others then
  get stacked diagnostics m = message_text, d = pg_exception_detail;
  return m || ':' || d;
end;
$$;
create function pg_temp.set_rules(org uuid, on_ boolean default true, max_ bigint default 5000, conf numeric default 0.8, cur text default 'EUR', sla int default 24) returns text language sql as $$
  select pg_temp.err(format('select public.update_approval_settings(%L, %L, %L, %L, %L, %L)', org, on_, max_, conf, cur, sla));
$$;

-- Settings --------------------------------------------------------------------------------------------------
reset role; select tests.act_as(pg_temp.u('m'));
select results_eq($$select auto_approve_enabled, auto_approve_max_minor, min_confidence, currency, sla_hours from public.get_approval_settings(pg_temp.org(1))$$,
  $$values (false, 0::bigint, 0.90, 'USD', 48)$$, 'without a row a member sees the defaults: automatic approval is off');
select is(pg_temp.set_rules(pg_temp.org(1)), 'forbidden', 'a member cannot change settings');
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.set_rules(pg_temp.org(1)), 'forbidden', 'nor an approver');
reset role; select tests.act_as(pg_temp.u('z'));
select is(pg_temp.set_rules(pg_temp.org(1)), 'forbidden', 'nor another organization''s owner');
select is(pg_temp.err($$select * from public.get_approval_settings(pg_temp.org(1))$$), 'forbidden', 'who cannot read them either');
reset role; select tests.act_as(pg_temp.u('a'));
select is(pg_temp.set_rules(pg_temp.org(1)), 'no error', 'an admin can');
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.set_rules(pg_temp.org(1), true, 7000), 'no error', 'an owner can, again');
select results_eq($$select auto_approve_enabled, auto_approve_max_minor, min_confidence, currency, sla_hours from public.get_approval_settings(pg_temp.org(1))$$,
  $$values (true, 7000::bigint, 0.80, 'EUR', 24)$$, 'the last change is what everyone reads');
select is_empty(
  $$select * from (values (pg_temp.set_rules(pg_temp.org(1), null)), (pg_temp.set_rules(pg_temp.org(1), max_ => -1)), (pg_temp.set_rules(pg_temp.org(1), max_ => 1000000000000001)), (pg_temp.set_rules(pg_temp.org(1), max_ => null)),
      (pg_temp.set_rules(pg_temp.org(1), conf => 0.49)), (pg_temp.set_rules(pg_temp.org(1), conf => 0.499)), (pg_temp.set_rules(pg_temp.org(1), conf => 0.895)), (pg_temp.set_rules(pg_temp.org(1), conf => 1.01)), (pg_temp.set_rules(pg_temp.org(1), conf => 'NaN')),
      (pg_temp.set_rules(pg_temp.org(1), conf => null)), (pg_temp.set_rules(pg_temp.org(1), cur => 'eur')), (pg_temp.set_rules(pg_temp.org(1), cur => 'EURO')), (pg_temp.set_rules(pg_temp.org(1), cur => null)),
      (pg_temp.set_rules(pg_temp.org(1), sla => 0)), (pg_temp.set_rules(pg_temp.org(1), sla => 169)), (pg_temp.set_rules(pg_temp.org(1), sla => null))) v(e) where e <> 'invalid_settings'$$,
  'every value outside its range is refused');
select is_empty(
  $$select * from (values (pg_temp.set_rules(pg_temp.org(1), max_ => 0, conf => 0.50, sla => 1)), (pg_temp.set_rules(pg_temp.org(1), max_ => 1000000000000000, conf => 1.00, sla => 168))) v(e) where e <> 'no error'$$,
  'the ends of each range are allowed');
select is(pg_temp.set_rules(pg_temp.org(1), true, 7000), 'no error', 'back to known settings');
reset role;

-- Starting a run -----------------------------------------------------------------------------------------------
select pg_temp.invoice(n) from generate_series(1, 9) n;
select pg_temp.invoice(20, 'm', 'uploading');
select pg_temp.invoice(30, 'z', 'uploaded', 2);
create temp table run1 as select public.enqueue_approval_run(pg_temp.i(1)) id;
select is(public.enqueue_approval_run(pg_temp.i(1)), (select id from run1), 'starting twice gives the same run');
select results_eq($$select n, status::text, auto_approve_enabled, auto_approve_max_minor, min_confidence, currency, sla_hours, workflow_id from public.approval_runs where invoice_id = pg_temp.i(1)$$,
  $$select 1, 'pending_start', true, 7000::bigint, 0.80, 'EUR', 24, 'approve-invoice:' || pg_temp.i(1) || ':1'$$, 'one run, with a copy of the settings and a fixed workflow id');
select results_eq($$select kind, payload, dedupe_key, delivered_at is null from public.workflow_outbox where invoice_id = pg_temp.i(1)$$,
  $$select 'start_run'::text, jsonb_build_object('run_id', id), 'start_run:' || id, true from run1$$, 'one outbox row, ids only, not delivered');
select results_eq($$select event from public.audit_log where invoice_id = pg_temp.i(1)$$, array['run_queued'], 'one timeline entry');
select is((select status::text from public.invoices where id = pg_temp.i(1)), 'processing', 'the invoice is being processed at once');
update public.approval_runs set status = 'running', started_at = now() where invoice_id = pg_temp.i(1);
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.set_rules(pg_temp.org(1), false, 1), 'no error', 'the settings change');
reset role;
select is((select auto_approve_max_minor from public.approval_runs where invoice_id = pg_temp.i(1)), 7000::bigint, 'a run that has started keeps its copy');
select is(pg_temp.err($$select public.enqueue_approval_run(pg_temp.i(20))$$), 'not_found', 'an unfinished upload cannot start');
select is(pg_temp.err($$select public.enqueue_approval_run(gen_random_uuid())$$), 'not_found', 'nor an unknown invoice');
select public.enqueue_approval_run(pg_temp.i(2)); select pg_temp.finish(2, 'approved');
select is(pg_temp.err($$select public.enqueue_approval_run(pg_temp.i(2))$$), 'not_startable', 'a decided invoice never starts again');
select public.enqueue_approval_run(pg_temp.i(30));
select results_eq($$select auto_approve_enabled, currency, sla_hours from public.approval_runs where invoice_id = pg_temp.i(30)$$, $$values (false, 'USD', 48)$$, 'an organization without settings gets the defaults');

-- Another reading -------------------------------------------------------------------------------------------------
insert into task select 3, null, pg_temp.reading(3);
update task set id = pg_temp.wait_for_person(3, reading) where n = 3;
create function pg_temp.again(num int) returns text language sql as $$ select pg_temp.err(format('select public.request_reextraction(%L)', pg_temp.i(num))); $$;
reset role; select tests.act_as(pg_temp.u('z'));
select is(pg_temp.again(3), 'not_found', 'another organization cannot ask for a reading');
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.again(4), 'not_waiting', 'an invoice nobody is waiting on has nothing to read again');
select is(pg_temp.again(1), 'not_waiting', 'nor one whose run has not reached a person');
select is(pg_temp.again(20), 'not_found', 'nor an unfinished upload');
select is(public.request_reextraction(pg_temp.i(3)), true, 'any member can ask while a person''s decision is awaited');
select is(public.request_reextraction(pg_temp.i(3)), false, 'asking again before it is read adds nothing');
reset role;
select is((select count(*)::int from public.workflow_outbox where invoice_id = pg_temp.i(3) and kind = 're_extract'), 1, 'one request is queued');
select is((select count(*)::int from public.audit_log where invoice_id = pg_temp.i(3) and event = 'reextraction_requested'), 1, 'and shown once');
select is((select due_at from public.approval_tasks where invoice_id = pg_temp.i(3)), now() + interval '48 hours', 'the clock does not restart');
update public.workflow_outbox set delivered_at = now() - interval '4 minutes' where invoice_id = pg_temp.i(3) and kind = 're_extract';
reset role; select tests.act_as(pg_temp.u('m'));
select is(public.request_reextraction(pg_temp.i(3)), false, 'nor while the workflow has just picked it up');
reset role;
select pg_temp.reading(3, age => '0');
reset role; select tests.act_as(pg_temp.u('m'));
select is(public.request_reextraction(pg_temp.i(3)), true, 'after that reading, a third can be asked for');
reset role;
update public.workflow_outbox set created_at = now() + interval '1 second', delivered_at = now() - interval '6 minutes' where invoice_id = pg_temp.i(3) and kind = 're_extract';
reset role; select tests.act_as(pg_temp.u('m'));
select is(public.request_reextraction(pg_temp.i(3)), true, 'a request that led to no reading does not block asking for ever');
reset role;
select pg_temp.reading(3);
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.again(3), 'invoice_run_limit', 'three readings are the limit');
reset role;
insert into task select 5, null, pg_temp.reading(5);
update task set id = pg_temp.wait_for_person(5, reading, interval '49 hours') where n = 5;
insert into public.invoice_extractions (org_id, invoice_id, status) values (pg_temp.org(1), pg_temp.i(5), 'running');
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.again(5), 'run_in_progress', 'not while a reading is running');
reset role;
update public.invoice_extractions set status = 'failed', error_code = 'provider_unavailable', finished_at = now() where invoice_id = pg_temp.i(5) and status = 'running';
insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, error_code) select pg_temp.org(1), pg_temp.i(9), 'failed', now(), 'provider_quota' from generate_series(1, 44);
reset role; select tests.act_as(pg_temp.u('m'));
select is((select count(*)::int from public.invoice_extractions where org_id = pg_temp.org(1)), 49, '49 readings today');
select is(pg_temp.again(5), 'no error', 'the 50th can still be asked for, and failures of the provider do not count against the invoice');
reset role;
insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, error_code) values (pg_temp.org(1), pg_temp.i(9), 'failed', now(), 'provider_quota');
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.again(5), 'daily_limit', 'the 51st cannot');
reset role;

-- Reopening -----------------------------------------------------------------------------------------------------------
create function pg_temp.reopen(num int) returns text language sql as $$ select pg_temp.err(format('select public.reopen_invoice(%L)', pg_temp.i(num))); $$;
select pg_temp.wait_for_person(6, null);
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.reopen(6), 'not_reopenable', 'a waiting invoice cannot be reopened');
select is(pg_temp.reopen(2), 'not_reopenable', 'nor a decided one');
reset role;
select pg_temp.finish(6, 'needs_attention');
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.reopen(6), 'forbidden', 'a member cannot reopen');
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.reopen(6), 'forbidden', 'nor an approver');
reset role; select tests.act_as(pg_temp.u('z'));
select is(pg_temp.reopen(6), 'not_found', 'nor another organization');
reset role; select tests.act_as(pg_temp.u('a'));
select is(pg_temp.reopen(6), 'no error', 'an admin can');
select is(pg_temp.reopen(6), 'not_reopenable', 'not twice at once');
reset role;
select results_eq($$select n, reopened, status::text from public.approval_runs where invoice_id = pg_temp.i(6) order by n$$,
  $$values (1, false, 'needs_attention'), (2, true, 'pending_start')$$, 'it gets a second run, marked as reopened');
select results_eq($$select event, actor_id from public.audit_log where invoice_id = pg_temp.i(6) order by id desc limit 1$$, $$values ('reopened', pg_temp.u('a'))$$, 'the timeline says who did it');
select pg_temp.finish(6, 'needs_attention');
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.reopen(6), 'not_reopenable', 'and never a second time');
reset role;

-- The queue ----------------------------------------------------------------------------------------------------------------
select pg_temp.invoice(40, 'p');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('p'))::text, true); -- the uploader starts these runs
insert into task select n, null, pg_temp.reading(n) from unnest(array[7, 40]) n;
update task set id = pg_temp.wait_for_person(n, reading, case n when 7 then interval '-1 hour' else interval '2 hours' end) where n in (7, 40);
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.err($$select * from public.list_approval_tasks(pg_temp.org(1))$$), 'forbidden', 'a member has no queue');
reset role; select tests.act_as(pg_temp.u('z'));
select is(pg_temp.err($$select * from public.list_approval_tasks(pg_temp.org(1))$$), 'forbidden', 'nor does another organization');
select is((select count(*)::int from public.list_approval_tasks(pg_temp.org(2))), 0, 'who sees only their own, empty queue');
reset role; select tests.act_as(pg_temp.u('p'));
select results_eq($$select invoice_id, vendor_name, total_minor, currency, uploader_email, can_approve, total_count from public.list_approval_tasks(pg_temp.org(1))$$,
  $$values (pg_temp.i(7), 'Vendor 7', 12000::bigint, 'USD', 'm-req@example.com', true, 4::bigint), (pg_temp.i(40), 'Vendor 40', 12000::bigint, 'USD', 'p-req@example.com', false, 4::bigint),
           (pg_temp.i(3), 'Vendor 3', 12000::bigint, 'USD', 'm-req@example.com', true, 4::bigint), (pg_temp.i(5), 'Vendor 5', 12000::bigint, 'USD', 'm-req@example.com', true, 4::bigint)$$,
  'overdue first, then by deadline; expired and decided tasks are gone; their own upload is listed but not approvable') ;
select is_empty($$select p from unnest(array[0, -1, 10001, null]) p where pg_temp.err(format('select * from public.list_approval_tasks(%L, %L)', pg_temp.org(1), p)) <> 'invalid_page'$$, 'a page outside the range is refused');
select is((select count(*)::int from public.list_approval_tasks(pg_temp.org(1), 2)), 0, 'the second page is empty');
reset role;
select pg_temp.invoice(n) from generate_series(100, 124) n;
select pg_temp.wait_for_person(n, null) from generate_series(100, 124) n;
reset role; select tests.act_as(pg_temp.u('o'));
select is((select count(*)::int from public.list_approval_tasks(pg_temp.org(1))), 25, 'a page holds 25');
select is((select count(*)::int from public.list_approval_tasks(pg_temp.org(1), 2)), 4, 'the rest is on the next page');
select is((select bool_or(can_approve) from public.list_approval_tasks(pg_temp.org(1), 2) where vendor_name is null), false, 'something that could not be read is not approvable');

-- The timeline ----------------------------------------------------------------------------------------------------------------
select public.decide_approval(id, 'rejected', '<b>Not ours</b>', reading) from task where n = 7;
reset role; select tests.act_as(pg_temp.u('m'));
select results_eq($$select run_number, event, actor_type, actor_email, note from public.list_timeline(pg_temp.i(7))$$,
  $$values (1, 'run_queued', 'user', 'p-req@example.com', null), (1, 'decision_made', 'user', 'o-req@example.com', '<b>Not ours</b>')$$, 'any member sees who did what, in order, with the typed reason');
reset role; select tests.act_as(pg_temp.u('z'));
select is((select count(*)::int from public.list_timeline(pg_temp.i(7))), 0, 'another organization sees nothing');
select is((select count(*)::int from public.list_timeline(gen_random_uuid())), 0, 'the same as for an unknown id');
reset role;
select is_empty($$select a.id from public.audit_log a where a.detail::text ilike '%vendor%' or a.detail::text ilike '%not ours%'$$, 'no text from an invoice or a person is in the log itself');
select public.add_audit_entry(r, 'due_soon', 'workflow') from public.approval_runs r, generate_series(1, 210) where r.invoice_id = pg_temp.i(1);
select results_eq($$select count(*)::int, (array_agg(event order by id desc))[1], count(*) filter (where event = 'timeline_truncated')::int from public.audit_log where invoice_id = pg_temp.i(1)$$,
  $$values (201, 'timeline_truncated', 1)$$, 'after 200 entries one last entry says the timeline was cut');

-- An invoice in every status past uploaded -----------------------------------------------------------------------------------------
select pg_temp.invoice(200 + n::int, 'm', s) from unnest(array['processing', 'awaiting_approval', 'approved', 'rejected', 'needs_attention']) with ordinality x(s, n);
reset role; select tests.act_as(pg_temp.u('o'));
select is_empty($$select n from generate_series(201, 205) n where pg_temp.err(format('select public.delete_invoice(%L)', pg_temp.i(n))) <> 'not_deletable'$$, 'cannot be deleted, not even by an owner');
select is_empty($$select n from generate_series(201, 205) n where pg_temp.err(format('select * from public.start_extraction(%L)', pg_temp.i(n))) <> 'not_found'$$, 'cannot be given a reading recorded by a member');
reset role; select tests.act_as(pg_temp.u('m'));
select is((select count(*)::int from public.invoices where id in (select pg_temp.i(n) from generate_series(201, 205) n)), 5, 'is still visible to members');
select is((select count(*)::int from generate_series(201, 205) n, public.get_invoice(pg_temp.i(n))), 5, 'opens');
select is((select max(total_count) from public.list_invoices(pg_temp.org(1))), (select count(*) from public.invoices where org_id = pg_temp.org(1)), 'is in the list');
select is((select count(*)::int from generate_series(201, 205) n where public.can_read_invoice_object(pg_temp.org(1) || '/' || pg_temp.i(n))), 5, 'its file can be downloaded');
select is((select count(*)::int from public.list_extractions(pg_temp.i(3))), 3, 'its readings are shown');
select is(pg_temp.err_with_detail(format('select * from public.create_invoice(%L, ''x.pdf'', ''application/pdf'', 10, %L)', pg_temp.org(1), encode(sha256('req201'), 'hex'))), 'duplicate_invoice:' || pg_temp.i(201), 'the same file is still a duplicate, and points at this one');
reset role; select tests.act_as(pg_temp.u('z'));
select is((select count(*)::int from generate_series(201, 205) n where public.can_read_invoice_object(pg_temp.org(1) || '/' || pg_temp.i(n)))
        + (select count(*)::int from generate_series(201, 205) n, public.get_invoice(pg_temp.i(n))), 0, 'and is still hidden from other organizations');
reset role;

select * from finish();
rollback;
