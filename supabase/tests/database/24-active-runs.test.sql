-- Spec 004 T7: the list of runs that should have a workflow.
begin;
select plan(10);

create function pg_temp.i(n int) returns uuid language sql immutable as $$ select ('2400c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
select tests.create_user('2400a0a0-0000-0000-0000-000000000001', 'o-active@example.com');
insert into public.organizations (id, name, slug, created_by)
  select ('2400b0b0-0000-0000-0000-00000000000' || n)::uuid, 'Active ' || n, 'active-org-' || n, '2400a0a0-0000-0000-0000-000000000001' from generate_series(1, 2) n;
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  select pg_temp.i(n), ('2400b0b0-0000-0000-0000-00000000000' || (1 + n % 2))::uuid, '2400a0a0-0000-0000-0000-000000000001', 'file.pdf', 'application/pdf', 1000,
         encode(sha256(convert_to('active' || n, 'UTF8')), 'hex'), 'uploaded', now() from generate_series(1, 5) n;
create temp table made as select n, public.enqueue_approval_run(pg_temp.i(n)) as run from generate_series(1, 5) n;
-- What is in the local database already does not count.
create function pg_temp.listed() returns text language sql as $$
  select coalesce(string_agg(m.n::text, ',' order by m.n), '') from public.wf_active_runs(null, 100) a join made m on m.run = a.run_id;
$$;

select is(pg_temp.listed(), '', 'a start that was not delivered is still the relay''s');
update public.workflow_outbox set delivered_at = now() where run_id in (select run from made where n <> 5);
select is(pg_temp.listed(), '1,2,3,4', 'delivered: listed, although no workflow has begun, and whatever the organization');
select public.wf_start_run(run, pg_temp.i(n)) from made where n = 2;
select public.wf_start_run(run, pg_temp.i(n)), public.wf_evaluate_rules(run, pg_temp.i(n)), public.wf_create_task(run, pg_temp.i(n)) from made where n = 3;
select is((select string_agg(r.status::text, ',' order by m.n) from made m join public.approval_runs r on r.id = m.run), 'pending_start,running,awaiting_human,pending_start,pending_start', 'one of each kind');
select is(pg_temp.listed(), '1,2,3,4', 'running and waiting for a person: listed');
select public.wf_finalize(run, pg_temp.i(n), 'failed', 'internal_error') from made where n = 4;
select is(pg_temp.listed(), '1,2,3', 'a run that has ended is not');
select results_eq(
  'select a.org_id, a.invoice_id, a.workflow_id from public.wf_active_runs(null, 100) a join made m on m.run = a.run_id where m.n = 3',
  $$select '2400b0b0-0000-0000-0000-000000000002'::uuid, pg_temp.i(3), 'approve-invoice:' || pg_temp.i(3) || ':1'$$, 'with what a workflow is started with');

create function pg_temp.walk() returns uuid[] language plpgsql as $$
declare found uuid[] := '{}'; page uuid[]; last uuid;
begin
  loop
    select array_agg(a.run_id) into page from public.wf_active_runs(last, 2) a;
    exit when page is null;
    found := found || page;
    last := page[cardinality(page)];
  end loop;
  return found;
end;
$$;
select is(pg_temp.walk(), (select array_agg(a.run_id) from public.wf_active_runs(null, 100) a), 'page by page gives the same runs, each once');
select throws_ok('select * from public.wf_active_runs(null, 0)', 'invalid_batch', 'not an empty page');
select throws_ok('select * from public.wf_active_runs(null, 101)', 'invalid_batch', 'nor a huge one');
select is_empty($$select r from unnest(array['anon', 'authenticated']) r where has_function_privilege(r, 'public.wf_active_runs(uuid, integer)', 'execute')$$, 'nobody signed in, or signed out, can call it');

select * from finish();
rollback;
