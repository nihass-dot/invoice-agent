-- Spec 004 T7: which runs should have a workflow. The bridge cannot read the tables, so this is how it finds a run whose
-- workflow is gone. Ids only, in pages: pass the last run of a page to get the next one.
create function public.wf_active_runs(after_run uuid default null, batch integer default 50)
returns table (run_id uuid, org_id uuid, invoice_id uuid, workflow_id text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if batch is null or batch not between 1 and 100 then
    raise exception 'invalid_batch';
  end if;

  return query
    select r.id, r.org_id, r.invoice_id, r.workflow_id
      from public.approval_runs r
     where r.finished_at is null
       and (after_run is null or r.id > after_run)
       -- A start that was not delivered yet is the relay's: it still tries.
       and exists (select 1 from public.workflow_outbox o where o.run_id = r.id and o.kind = 'start_run' and o.delivered_at is not null)
     order by r.id
     limit batch;
end;
$$;

revoke all on function public.wf_active_runs(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.wf_active_runs(uuid, integer) to service_role;
