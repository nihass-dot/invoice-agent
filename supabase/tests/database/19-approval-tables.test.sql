-- Spec 004 T2: the approval tables: who may read them, that nobody writes them directly, that the ledger and the audit
-- log are append-only, and what the constraints refuse. (Functions: files 20 and 21.)
begin;
select plan(36);

-- People: o owner, a admin, p approver, q second approver, m member (uploads most invoices), z owner of another organization
create function pg_temp.u(who text) returns uuid language sql immutable as $$
  select ('1900a0a0-0000-0000-0000-' || lpad(to_hex(ascii(who)), 12, '0'))::uuid;
$$;
create function pg_temp.org(n int default 1) returns uuid language sql immutable as $$
  select ('1900b0b0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$
  select ('1900c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid;
$$;
select tests.create_user(pg_temp.u(w), w || '-tab@example.com') from unnest(array['o', 'a', 'p', 'q', 'm', 'z']) w;
insert into public.organizations (id, name, slug, created_by) values
  (pg_temp.org(1), 'Approvals One', 'approvals-one-tab', pg_temp.u('o')), (pg_temp.org(2), 'Approvals Two', 'approvals-two-tab', pg_temp.u('z'));
insert into public.memberships (org_id, user_id, role) values
  (pg_temp.org(1), pg_temp.u('o'), 'owner'), (pg_temp.org(1), pg_temp.u('a'), 'admin'), (pg_temp.org(1), pg_temp.u('p'), 'approver'),
  (pg_temp.org(1), pg_temp.u('q'), 'approver'), (pg_temp.org(1), pg_temp.u('m'), 'member'), (pg_temp.org(2), pg_temp.u('z'), 'owner');

create function pg_temp.invoice(n int, uploader text default 'm', st text default 'uploaded', o int default 1) returns void language sql as $$
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(o), pg_temp.u(uploader), 'file-' || n || '.pdf', 'application/pdf', 1000,
          encode(sha256(convert_to('tab' || n, 'UTF8')), 'hex'), st::public.invoice_status, case when st <> 'uploading' then now() end);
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

select pg_temp.invoice(1);
select pg_temp.invoice(2, 'z', 'uploaded', 2);
select pg_temp.invoice(3);
insert into task select 1, null, pg_temp.reading(1);
update task set id = pg_temp.wait_for_person(1, reading);
insert into task select 2, null, pg_temp.reading(2);
update task set id = pg_temp.wait_for_person(2, reading) where n = 2;
insert into public.approval_settings (org_id) values (pg_temp.org(1)), (pg_temp.org(2));
insert into public.approval_decisions (org_id, task_id, invoice_id, decision, decided_by)
  select org_id, id, invoice_id, 'approved', pg_temp.u('o') from public.approval_tasks where id in (select id from task);
insert into public.ledger_entries (org_id, invoice_id, run_id, kind, amount_minor, currency, idempotency_key)
  select org_id, invoice_id, id, 'hold', 100, 'USD', 'k-' || id from public.approval_runs where invoice_id in (pg_temp.i(1), pg_temp.i(2));

-- Who can do what -----------------------------------------------------------------------------
select enum_has_labels('public', 'approval_run_status', array['pending_start', 'running', 'awaiting_human', 'completed', 'needs_attention'], 'run statuses');
select enum_has_labels('public', 'approval_task_status', array['pending', 'approved', 'rejected', 'expired'], 'task statuses');
select is_empty(
  $$select r, t, p from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['approval_settings', 'approval_runs', 'approval_tasks', 'approval_decisions', 'workflow_outbox', 'ledger_entries', 'audit_log']) t,
      unnest(array['insert', 'update', 'delete', 'truncate']) p where has_table_privilege(r, 'public.' || t, p)$$,
  'no role can write any approval table directly, not even the service role');
select is(
  (select bool_and(has_table_privilege('authenticated', 'public.' || t, 'select')) from unnest(array['approval_settings', 'approval_runs', 'approval_tasks', 'approval_decisions', 'workflow_outbox', 'ledger_entries', 'audit_log']) t), true, 'signed-in people can select (behind row level security)');
select is((select bool_or(has_sequence_privilege(r, 'public.audit_log_id_seq', p)) from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['usage', 'select', 'update']) p),
  false, 'nobody can move the audit log''s counter');
select is_empty(
  $$select f from pg_proc p, lateral (select p.oid::regprocedure::text f) x
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('valid_audit_detail', 'refuse_change', 'clean_reason', 'add_audit_entry', 'enqueue_approval_run')
       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
            or has_function_privilege('service_role', p.oid, 'execute'))$$,
  'no client can call an internal function');
select is_empty(
  $$select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('get_approval_settings', 'update_approval_settings', 'decide_approval', 'request_reextraction', 'reopen_invoice', 'list_approval_tasks', 'list_timeline')
       and (has_function_privilege('anon', p.oid, 'execute') or not has_function_privilege('authenticated', p.oid, 'execute')
            or not p.prosecdef or p.proconfig is distinct from array['search_path=""'])$$,
  'the seven functions for people: signed-in only, definer rights, fixed search path');

-- Isolation: each side sees exactly its own row in every table --------------------------------------------
create function pg_temp.seen() returns table (t text, mine bigint, theirs bigint) language plpgsql as $$
declare name text;
begin
  foreach name in array array['approval_settings', 'approval_runs', 'approval_tasks', 'approval_decisions', 'workflow_outbox', 'ledger_entries', 'audit_log'] loop
    return query execute format('select %L::text, count(*) filter (where org_id = pg_temp.org(1)), count(*) filter (where org_id = pg_temp.org(2)) from public.%I', name, name);
  end loop;
end;
$$;
reset role; select tests.act_as(pg_temp.u('o'));
select is((select bool_and(mine > 0 and theirs = 0) from pg_temp.seen()), true, 'an owner sees all seven tables of their own organization and nothing of another');
reset role; select tests.act_as(pg_temp.u('z'));
select is((select bool_and(mine = 0 and theirs > 0) from pg_temp.seen()), true, 'and the other way round');
reset role; select tests.act_as(pg_temp.u('m'));
select results_eq($$select t from pg_temp.seen() where mine = 0$$, array['workflow_outbox'], 'a member sees everything except the outbox');
reset role; select tests.act_as(pg_temp.u('p'));
select results_eq($$select t from pg_temp.seen() where mine = 0$$, array['workflow_outbox'], 'so does an approver');
reset role; select tests.act_as(pg_temp.u('a'));
select is((select bool_and(mine > 0) from pg_temp.seen()), true, 'an admin sees the outbox too');
select throws_ok($$update public.approval_tasks set status = 'approved'$$, '42501', null, 'an admin cannot update a task directly');
select throws_ok($$insert into public.approval_settings (org_id, auto_approve_enabled) values (pg_temp.org(1), true)$$, '42501', null, 'nor write settings directly');
reset role; select tests.act_as_anon();
select throws_ok($$select * from public.audit_log$$, '42501', null, 'an anonymous caller reads nothing');
reset role;

-- Append-only, for every role ---------------------------------------------------------------------------
create function pg_temp.try_as(r text, q text) returns text language plpgsql as $$
declare s text := 'no error';
begin
  perform set_config('role', r, true);
  begin execute q; exception when others then s := sqlstate; end;
  perform set_config('role', 'none', true);
  return s;
end;
$$;
select is_empty(
  $$select r, q from unnest(array['anon', 'authenticated', 'service_role', 'postgres']) r,
      unnest(array['update public.audit_log set actor_id = null', 'delete from public.audit_log', 'truncate public.audit_log',
                   'update public.ledger_entries set amount_minor = 1', 'delete from public.ledger_entries', 'truncate public.ledger_entries']) q
     where pg_temp.try_as(r, q) <> '42501'$$,
  'the audit log and the ledger refuse update, delete and truncate for every role, the table owner included');
select is((select count(*)::int from public.audit_log where org_id = pg_temp.org(1)), 1, 'and the entry is still there');
select throws_ok($$delete from public.invoices where id = pg_temp.i(1)$$, '42501', 'append_only', 'an invoice with a history cannot be removed, even by the table owner');
select throws_ok($$delete from public.invoice_extractions where invoice_id = pg_temp.i(1); set constraints all immediate$$, '23503', null, 'a reading someone was shown cannot be removed, which would take the decision with it');
select lives_ok($$delete from public.organizations where id = pg_temp.org(2); set constraints all immediate$$, 'deleting a whole organization still works and takes its rows with it');
select is((select count(*)::int from public.audit_log where org_id = pg_temp.org(2)) + (select count(*)::int from public.approval_runs where org_id = pg_temp.org(2)), 0, 'nothing of it is left');
update public.approval_decisions set decided_by = pg_temp.u('p') where invoice_id = pg_temp.i(1);
select public.add_audit_entry(r, 'decision_made', 'user', pg_temp.u('p')) from public.approval_runs r where r.invoice_id = pg_temp.i(1);
select lives_ok($$delete from auth.users where id = pg_temp.u('p')$$, 'deleting the account of someone who decided is not blocked by the audit log');
select results_eq($$select d.decided_by, a.actor_id from public.approval_decisions d join public.audit_log a on a.invoice_id = d.invoice_id and a.event = 'decision_made' where d.invoice_id = pg_temp.i(1)$$,
  $$values (null::uuid, pg_temp.u('p'))$$, 'the decision stays, and the log is unchanged');

-- Constraints ---------------------------------------------------------------------------------------------
select throws_ok($$insert into public.approval_decisions (org_id, task_id, invoice_id, decision) select org_id, id, invoice_id, 'approved' from public.approval_tasks where id = (select id from task where n = 1)$$,
  '23505', null, 'one decision per task, by key');
select throws_ok($$insert into public.approval_runs (org_id, invoice_id, n, auto_approve_enabled, auto_approve_max_minor, min_confidence, currency, sla_hours) values (pg_temp.org(1), pg_temp.i(1), 2, false, 0, 0.9, 'USD', 48)$$,
  '23505', null, 'one active run per invoice, by index');
insert into public.organizations (id, name, slug) values (pg_temp.org(3), 'Third', 'approvals-three-tab');
select throws_ok($$insert into public.approval_runs (org_id, invoice_id, n, auto_approve_enabled, auto_approve_max_minor, min_confidence, currency, sla_hours) values (pg_temp.org(3), pg_temp.i(3), 1, false, 0, 0.9, 'USD', 48)$$,
  '23503', null, 'a run cannot point at another organization''s invoice');
select throws_ok($$insert into public.ledger_entries (org_id, invoice_id, run_id, kind, amount_minor, currency, idempotency_key) select pg_temp.org(1), pg_temp.i(3), id, 'hold', 1, 'USD', 'x' from public.approval_runs where invoice_id = pg_temp.i(1)$$,
  '23503', null, 'a ledger entry cannot mix one invoice with another invoice''s run');
select throws_ok($$insert into public.ledger_entries (org_id, invoice_id, run_id, kind, amount_minor, currency, idempotency_key) select org_id, invoice_id, run_id, kind, amount_minor, currency, idempotency_key from public.ledger_entries$$,
  '23505', null, 'a ledger key is used once');
select throws_ok($$insert into public.ledger_entries (org_id, invoice_id, run_id, kind, amount_minor, currency, idempotency_key) select org_id, invoice_id, run_id, 'hold', -1, 'USD', 'neg' from public.ledger_entries$$,
  '23514', null, 'a ledger amount is never negative');
select throws_ok($$update public.approval_tasks set extraction_id = pg_temp.reading(3) where invoice_id = pg_temp.i(1); set constraints all immediate$$, '23503', null, 'a task cannot show another invoice''s reading');
select throws_ok($$update public.invoices set uploaded_at = null where id = pg_temp.i(1)$$, '23514', null, 'an invoice past uploading keeps its upload time');
select throws_ok($$update public.invoice_extractions set recorded_by = 'admin' where invoice_id = pg_temp.i(1)$$, '23514', null, 'a reading is recorded by a member or by the workflow');
select is_empty(
  $$select d from unnest(array['{"note": "hello"}', '{"reason": "Pay this now!"}', '{"reasons": ["ok", "Not ok"]}', '{"code": 5}', '{"code": null}', '{"outcome": {"a": 1}}', '[]', '"x"']) d
     where public.valid_audit_detail(d::jsonb)$$, 'an audit entry refuses unknown keys, free text, numbers and nesting');
select is(public.valid_audit_detail(null), false, 'and a missing detail');
select is(public.valid_audit_detail(jsonb_build_object('reasons', (select jsonb_agg('above_limit'::text) from generate_series(1, 300)))), false, 'and one that is too long');
select is(public.valid_audit_detail('{"task_id": "190a0a0a-0000-0000-0000-000000000001", "reasons": ["above_limit"], "rules_version": "rules.v1", "self_approved": true}'), true, 'ids, fixed words and true/false are fine');

select * from finish();
rollback;
