-- Spec 004 T2: decide_approval (rules 8 to 12): who may decide, on what, and only once.
begin;
select plan(50);

-- People: o owner, a admin, p approver, q second approver, m member (uploads most invoices), z owner of another organization
create function pg_temp.u(who text) returns uuid language sql immutable as $$
  select ('2000a0a0-0000-0000-0000-' || lpad(to_hex(ascii(who)), 12, '0'))::uuid;
$$;
create function pg_temp.org(n int default 1) returns uuid language sql immutable as $$
  select ('2000b0b0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$
  select ('2000c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
select tests.create_user(pg_temp.u(w), w || '-dec@example.com') from unnest(array['o', 'a', 'p', 'q', 'm', 'z']) w;
insert into public.organizations (id, name, slug, created_by) values
  (pg_temp.org(1), 'Approvals One', 'approvals-one-dec', pg_temp.u('o')), (pg_temp.org(2), 'Approvals Two', 'approvals-two-dec', pg_temp.u('z'));
insert into public.memberships (org_id, user_id, role) values
  (pg_temp.org(1), pg_temp.u('o'), 'owner'), (pg_temp.org(1), pg_temp.u('a'), 'admin'), (pg_temp.org(1), pg_temp.u('p'), 'approver'),
  (pg_temp.org(1), pg_temp.u('q'), 'approver'), (pg_temp.org(1), pg_temp.u('m'), 'member'), (pg_temp.org(2), pg_temp.u('z'), 'owner');

create function pg_temp.invoice(n int, uploader text default 'm', st text default 'uploaded', o int default 1) returns void language sql as $$
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(o), pg_temp.u(uploader), 'file-' || n || '.pdf', 'application/pdf', 1000,
          encode(sha256(convert_to('dec' || n, 'UTF8')), 'hex'), st::public.invoice_status, case when st <> 'uploading' then now() end);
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

-- 1 to 6 uploaded by the member; 7 by an approver, 8 by the admin, 9 by the owner
select pg_temp.invoice(n, case n when 7 then 'p' when 8 then 'a' when 9 then 'o' else 'm' end) from generate_series(1, 18) n;
insert into task select n, null, case when n = 11 then null when n = 12 then pg_temp.reading(n, null) when n = 13 then pg_temp.reading(n, 5000, null)
  when n = 14 then pg_temp.reading(n, 0) when n = 15 then pg_temp.reading(n, -5000) else pg_temp.reading(n) end from generate_series(1, 18) n;
update task set id = pg_temp.wait_for_person(n, reading);
create function pg_temp.decide(num int, what text, why text default null) returns text language sql as $$
  select pg_temp.err(format('select public.decide_approval(%L, %L, %L, %L)', t.id, what, why, t.reading)) from task t where t.n = num;
$$;

-- Not allowed at all ---------------------------------------------------------------------------------------
reset role; select tests.act_as_anon();
select throws_ok($$select public.decide_approval(null, 'approved', null, null)$$, '42501', null, 'an anonymous caller cannot call it');
reset role;
select set_config('request.jwt.claims', '{"role": "authenticated"}', true);
set local role authenticated;
select is(pg_temp.decide(1, 'approved'), 'not_authenticated', 'a caller without an id is refused');
reset role; select tests.act_as(pg_temp.u('m'));
select is(pg_temp.decide(1, 'approved'), 'forbidden', 'a member cannot approve');
select is(pg_temp.decide(1, 'rejected', 'no'), 'forbidden', 'a member cannot reject');
reset role; select tests.act_as(pg_temp.u('z'));
select is(pg_temp.decide(1, 'approved'), 'not_found', 'another organization''s owner is told it does not exist');
select is(pg_temp.err($$select public.decide_approval(gen_random_uuid(), 'approved', null, null)$$), 'not_found', 'the same as for an unknown id');
reset role;
select is((select count(*)::int from public.approval_decisions), 0, 'none of that recorded a decision');

-- Each role that may decide ---------------------------------------------------------------------------------
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.decide(1, 'approved'), 'no error', 'an approver can approve');
select is(pg_temp.decide(4, 'rejected', 'Wrong amount'), 'no error', 'an approver can reject with a reason');
reset role; select tests.act_as(pg_temp.u('a'));
select is(pg_temp.decide(2, 'approved', '  Checked  '), 'no error', 'an admin can approve, with an optional reason');
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.decide(3, 'approved'), 'no error', 'an owner can approve');
reset role;
select results_eq(
  $$select d.decision, d.reason, d.decided_by, d.self_approved, d.extraction_id = t.reading, k.status::text from public.approval_decisions d
     join task t on t.id = d.task_id join public.approval_tasks k on k.id = d.task_id order by t.n$$,
  $$values ('approved', null, pg_temp.u('p'), false, true, 'approved'), ('approved', 'Checked', pg_temp.u('a'), false, true, 'approved'),
           ('approved', null, pg_temp.u('o'), false, true, 'approved'), ('rejected', 'Wrong amount', pg_temp.u('p'), false, true, 'rejected')$$,
  'each decision records what, why, who and the reading it was made on');
select results_eq(
  $$select o.kind, o.payload, o.dedupe_key from public.workflow_outbox o join task t on t.n = 1 join public.approval_decisions d on d.task_id = t.id
     where o.invoice_id = pg_temp.i(1) and o.kind <> 'start_run'$$,
  $$select 'signal_decision'::text, jsonb_build_object('run_id', k.run_id, 'decision_id', d.id), 'signal_decision:' || d.id from task t
     join public.approval_tasks k on k.id = t.id join public.approval_decisions d on d.task_id = t.id where t.n = 1$$,
  'the workflow is told, with ids only');
select results_eq($$select actor_type, actor_id, detail ->> 'decision', (detail ->> 'self_approved')::boolean from public.audit_log where invoice_id = pg_temp.i(4) and event = 'decision_made'$$,
  $$values ('user', pg_temp.u('p'), 'rejected', false)$$, 'the timeline names the person and the decision, not the reason they typed');
select is((select status::text from public.invoices where id = pg_temp.i(1)), 'awaiting_approval', 'the invoice itself changes only when the workflow finishes');

-- Once ---------------------------------------------------------------------------------------------------------
reset role; select tests.act_as(pg_temp.u('q'));
select is(pg_temp.decide(1, 'rejected', 'late'), 'already_decided:approved', 'a second decision is refused and says what was decided');
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.decide(4, 'approved'), 'already_decided:rejected', 'the same person cannot change their mind either');
reset role;
select is((select count(*)::int from public.approval_decisions where invoice_id in (pg_temp.i(1), pg_temp.i(4))), 2, 'and nothing was added');
select is((select count(*)::int from public.workflow_outbox where invoice_id = pg_temp.i(1) and kind = 'signal_decision'), 1, 'the workflow is told once');
update public.approval_tasks set status = 'expired' where id = (select id from task where n = 5);
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.decide(5, 'approved'), 'already_decided:expired', 'an expired task can no longer be approved');

-- The uploader ---------------------------------------------------------------------------------------------------
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.decide(7, 'approved'), 'own_invoice', 'an approver cannot approve their own upload');
select is(pg_temp.decide(7, 'rejected', 'My mistake'), 'no error', 'but can reject it');
reset role; select tests.act_as(pg_temp.u('a'));
select is(pg_temp.decide(8, 'approved'), 'own_invoice', 'nor can an admin');
reset role; select tests.act_as(pg_temp.u('q'));
select is(pg_temp.decide(8, 'approved'), 'no error', 'someone else can');
reset role; select tests.act_as(pg_temp.u('o'));
select is(pg_temp.decide(9, 'approved'), 'no error', 'an owner can approve their own upload');
reset role;
select is((select self_approved from public.approval_decisions where invoice_id = pg_temp.i(9)), true, 'and it is marked');
select is((select detail ->> 'self_approved' from public.audit_log where invoice_id = pg_temp.i(9) and event = 'decision_made'), 'true', 'on the timeline too');
select is((select self_approved from public.approval_decisions where invoice_id = pg_temp.i(7)), false, 'rejecting your own upload is not a self-approval');

-- What was seen ---------------------------------------------------------------------------------------------------
update public.approval_tasks set extraction_id = pg_temp.reading(10, 99999, 'USD', '1 second') where id = (select id from task where n = 10);
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.decide(10, 'approved'), 'stale_extraction', 'approving an older reading is refused');
select is(pg_temp.decide(10, 'rejected', 'x'), 'stale_extraction', 'so is rejecting it');
select is(pg_temp.err(format('select public.decide_approval(%L, ''approved'', null, null)', (select id from task where n = 10))), 'stale_extraction', 'leaving the reading out does not get around it');
select is(pg_temp.err(format('select public.decide_approval(%L, ''approved'', null, %L)', (select id from task where n = 10), (select extraction_id from public.approval_tasks where invoice_id = pg_temp.i(10)))),
  'no error', 'the current reading is accepted');

-- What approving needs ---------------------------------------------------------------------------------------------
select is(pg_temp.decide(11, 'approved'), 'missing_total', 'nothing could be read: it cannot be approved');
select is(pg_temp.decide(11, 'rejected', 'Unreadable'), 'no error', 'but it can be rejected');
select is(pg_temp.decide(12, 'approved'), 'missing_total', 'a missing total cannot be approved');
select is(pg_temp.decide(13, 'approved'), 'missing_total', 'nor a missing currency');
select is(pg_temp.decide(14, 'approved'), 'no error', 'a total of zero can');
select is(pg_temp.decide(15, 'approved'), 'negative_total', 'a negative total (credit note) cannot');

-- What rejecting needs -----------------------------------------------------------------------------------------------
select is(pg_temp.decide(6, 'rejected'), 'reason_required', 'rejecting needs a reason');
select is(pg_temp.decide(6, 'rejected', E' \n\t ' || U&'\200B'), 'reason_required', 'blank or invisible text is not a reason');
select is_empty($$select w from unnest(array[U&'\200D', U&'\00A0', U&'\3000\200C \2003', U&'\2800']) w where pg_temp.decide(6, 'rejected', w) <> 'reason_required'$$, 'nor are joiners and unusual spaces alone');
select is(pg_temp.decide(6, 'rejected', repeat('x', 501)), 'reason_too_long', '501 characters are too many');
select is(pg_temp.decide(6, 'maybe', 'x'), 'invalid_decision', 'only approved and rejected exist');
select is(pg_temp.err(format('select public.decide_approval(%L, null, ''x'', %L)', id, reading)), 'invalid_decision', 'and not nothing') from task where n = 6;
select is(pg_temp.decide(6, 'rejected', repeat('x', 500)), 'no error', '500 characters are fine');
select is(pg_temp.decide(16, 'rejected', E'  Line one\r\nline\u0007 two' || U&'\202E' || E' <b>क्\u200Dष</b>'), 'no error', 'control and direction characters are accepted');
reset role;
select is((select reason from public.approval_decisions where invoice_id = pg_temp.i(16)), E'Line one line two <b>क्\u200Dष</b>', 'and stored without them, as one plain line; HTML stays text and Hindi joiners stay');

-- Removed or demoted while looking at the task --------------------------------------------------------------------------
delete from public.memberships where user_id = pg_temp.u('q');
update public.memberships set role = 'member' where user_id = pg_temp.u('p') and org_id = pg_temp.org(1);
reset role; select tests.act_as(pg_temp.u('q'));
select is(pg_temp.decide(17, 'approved'), 'not_found', 'a removed approver can no longer see or decide it');
reset role; select tests.act_as(pg_temp.u('p'));
select is(pg_temp.decide(17, 'approved'), 'forbidden', 'a demoted approver can no longer decide');
reset role;
select is((select count(*)::int from public.approval_decisions where invoice_id = pg_temp.i(17)), 0, 'nothing was recorded for them');

select * from finish();
rollback;
