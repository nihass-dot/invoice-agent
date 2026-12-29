-- Spec 004 T3: the functions of the trusted worker (`wf_*`, ADR 0007) and the rule set `rules.v1`.
--
--   wf_claim_outbox        up to 50 pieces of work, each lent for one minute; at most 100 run starts per organization and UTC day
--   wf_mark_delivered      a piece of work was delivered, or failed and is tried again later
--   wf_start_run           the run begins, with the organization's settings of this moment
--   wf_run_state           what the database knows about a run, the person's decision included
--   wf_start_extraction    a reading begins (limits of spec 003); the same attempt again returns the same reading
--   wf_record_extraction   its result; a waiting person is shown this reading from the same moment
--   wf_fail_extraction     it failed
--   wf_evaluate_rules      `rules.v1`: auto_approve or needs_human, from stored facts only
--   wf_create_task         puts the invoice in front of a person
--   wf_escalate            the task is overdue
--   wf_expire              nobody decided in time
--   wf_ledger              hold, post or release in the simulated ledger
--   wf_finalize            the end of a run
--   wf_note                `due_soon`, or a reading that could not even start
--
-- Only the service role can call them. They do not trust it with a decision: the rules take no input, an approval needs
-- the rules' or a person's recorded yes, and a run cannot end with money still reserved. Every function that works on a
-- run takes the invoice's id too and answers `not_found` when the two do not belong together. Each may be repeated
-- without a second effect. All of them lock the run first, then its task.
--
-- Error codes (message text): not_found, not_active, not_due, run_in_progress, invoice_run_limit, daily_limit,
-- invalid_result, invalid_error_code, invalid_event, invalid_kind, invalid_outcome, invalid_reason, invalid_batch,
-- invalid_sla, invalid_attempt, already_finished, already_decided, already_released, not_approved, not_decided, not_posted,
-- ledger_open.

-- ---------------------------------------------------------------------------------------------
-- What the rules decided, kept on the run (rule 7). The settings they used are already there.
-- ---------------------------------------------------------------------------------------------
alter table public.approval_runs
  add column rules_version text,
  add column rules_decision text check (rules_decision in ('auto_approve', 'needs_human')),
  add column rules_reasons text[],
  add column rules_extraction_id uuid,
  add column rules_decided_at timestamptz,
  add constraint approval_runs_rules_extraction_fkey foreign key (rules_extraction_id, invoice_id)
    references public.invoice_extractions (id, invoice_id) deferrable initially deferred,
  add constraint approval_runs_rules_all_or_nothing check (
    (rules_decision is null) = (rules_version is null) and (rules_decision is null) = (rules_reasons is null)
    and (rules_decision is null) = (rules_decided_at is null) and (rules_decision is not null or rules_extraction_id is null)),
  -- An automatic approval has a reading and nothing against it; a person is asked for at least one reason.
  add constraint approval_runs_rules_reasons_match check (
    rules_decision is null
    or (rules_decision = 'auto_approve' and cardinality(rules_reasons) = 0 and rules_extraction_id is not null and not reopened)
    or (rules_decision = 'needs_human' and cardinality(rules_reasons) > 0));

-- Which step of which run made a reading, so a step repeated after a crash finds the reading it already made.
alter table public.invoice_extractions
  add column approval_run_id uuid,
  add column attempt text check (attempt ~ '^[a-z0-9][a-z0-9_.:-]{0,99}$'),
  add constraint invoice_extractions_approval_run_fkey foreign key (approval_run_id, invoice_id, org_id)
    references public.approval_runs (id, invoice_id, org_id) on delete cascade,
  add constraint invoice_extractions_attempt_once unique (approval_run_id, attempt),
  add constraint invoice_extractions_attempt_is_workflow check (
    (approval_run_id is null) = (attempt is null) and (approval_run_id is null or recorded_by = 'workflow'));

-- Invoices and readings change through functions only, for the service role too: it could otherwise mark an invoice
-- approved, or change a total after a person has seen it.
revoke insert, update, delete, truncate on public.invoices, public.invoice_extractions from service_role;

-- A claim outlives the call that made it, so it is a loan with an end, not a row lock.
alter table public.workflow_outbox
  add column available_at timestamptz not null default now(),
  add column first_claimed_at timestamptz;

create index workflow_outbox_starts_idx on public.workflow_outbox (org_id, delivered_at) where kind = 'start_run';

-- ---------------------------------------------------------------------------------------------
-- Internal helpers: nobody can call them directly
-- ---------------------------------------------------------------------------------------------
create function public.lock_approval_run(run uuid, invoice uuid)
returns public.approval_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs;
begin
  select * into r from public.approval_runs a where a.id = run and a.invoice_id = invoice for update;
  if not found then
    raise exception 'not_found';
  end if;
  return r;
end;
$$;

-- The reading a person is shown: the newest one that has a result, whoever recorded it (rule 3). Null if there is none.
create function public.newest_result(invoice uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select e.id from public.invoice_extractions e
   where e.invoice_id = invoice and e.status in ('succeeded', 'needs_review')
   order by e.started_at desc, e.id desc limit 1;
$$;

-- One ledger entry and its line on the timeline. The caller holds the run's lock and has checked everything.
create function public.write_ledger_entry(run public.approval_runs, entry_kind text, amount bigint, cur text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  entry uuid;
begin
  insert into public.ledger_entries (org_id, invoice_id, run_id, kind, amount_minor, currency, idempotency_key)
  values (run.org_id, run.invoice_id, run.id, entry_kind, amount, cur, 'invoice:' || run.invoice_id::text || ':run:' || run.n::text || ':' || entry_kind)
  returning id into entry;
  perform public.add_audit_entry(run, 'ledger_' || entry_kind, 'workflow', null, jsonb_build_object('ledger_entry_id', entry));
  if entry_kind = 'release' and exists (select 1 from public.ledger_entries l where l.run_id = run.id and l.kind = 'post') then
    perform public.add_audit_entry(run, 'compensation', 'workflow', null, jsonb_build_object('ledger_entry_id', entry));
  end if;
  return entry;
end;
$$;

-- Every failed reading of this run is on its timeline once, also when somebody else's call noticed that it timed out
-- (list_extractions, or another invoice's start).
create function public.note_failed_readings(run public.approval_runs)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  x record;
begin
  for x in
    select e.id, e.error_code from public.invoice_extractions e
     where e.approval_run_id = run.id and e.status = 'failed'
       and not exists (select 1 from public.audit_log a
                        where a.run_id = run.id and a.event = 'extraction_failed' and a.detail ->> 'extraction_id' = e.id::text)
     order by e.started_at, e.id
  loop
    perform public.add_audit_entry(run, 'extraction_failed', 'workflow', null, jsonb_build_object('extraction_id', x.id, 'code', x.error_code));
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The outbox
-- ---------------------------------------------------------------------------------------------
create function public.wf_claim_outbox(batch integer default 10)
returns table (outbox_id uuid, kind text, org_id uuid, run_id uuid, invoice_id uuid, workflow_id text, decision_id uuid, attempts integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  today timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
begin
  if batch is null or batch not between 1 and 50 then
    raise exception 'invalid_batch';
  end if;

  -- One claim at a time, so two relays cannot both count 99 starts.
  perform pg_advisory_xact_lock(hashtextextended('approval_desk.wf_claim_outbox', 0));

  -- Work for a run that is already over has no workflow to go to: it would be tried for ever.
  update public.workflow_outbox o
     set delivered_at = now(), last_error_code = 'run_finished'
    from public.approval_runs r
   where r.id = o.run_id and r.finished_at is not null and o.delivered_at is null;

  return query
    -- Delivered today, or handed out and still being tried (which may well succeed today).
    with started as (
      select o.org_id, count(*) as n from public.workflow_outbox o
       where o.kind = 'start_run' and o.first_claimed_at is not null and (o.delivered_at is null or o.delivered_at >= today)
       group by o.org_id
    ), waiting as (
      select o.id, row_number() over (partition by o.org_id order by o.created_at, o.id) as place
        from public.workflow_outbox o
       where o.kind = 'start_run' and o.delivered_at is null and o.first_claimed_at is null
    ), ready as (
      select o.id from public.workflow_outbox o
        left join waiting w on w.id = o.id
        left join started s on s.org_id = o.org_id
       where o.delivered_at is null and o.available_at <= now()
         -- Rule 21: a start over the day's 100 stays here until tomorrow. Trying one again is not a new start.
         and (w.id is null or w.place + coalesce(s.n, 0) <= 100)
       order by o.created_at, o.id
       limit batch
       for update of o skip locked
    ), claimed as (
      update public.workflow_outbox o
         set attempts = o.attempts + 1, available_at = now() + interval '1 minute', first_claimed_at = coalesce(o.first_claimed_at, now())
        from ready where o.id = ready.id
      returning o.*
    )
    select c.id, c.kind, c.org_id, c.run_id, c.invoice_id, r.workflow_id, (c.payload ->> 'decision_id')::uuid, c.attempts
      from claimed c join public.approval_runs r on r.id = c.run_id
     order by c.created_at, c.id;
end;
$$;

-- Without an error: delivered. With one: tried again after 2, 4, 8... seconds, at most 5 minutes.
create function public.wf_mark_delivered(outbox uuid, error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if error !~ '^[a-z][a-z_]{0,49}$' then
    raise exception 'invalid_error_code';
  end if;

  update public.workflow_outbox o
     set delivered_at = case when error is null then now() end,
         last_error_code = coalesce(error, o.last_error_code),
         available_at = case when error is null then o.available_at
                             else now() + least(300, power(2, least(o.attempts, 9))) * interval '1 second' end
   where o.id = outbox and o.delivered_at is null;
  if not found and not exists (select 1 from public.workflow_outbox o where o.id = outbox) then
    raise exception 'not_found';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The run
-- ---------------------------------------------------------------------------------------------
create function public.wf_start_run(run uuid, invoice uuid)
returns table (run_status public.approval_run_status, sla_seconds integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  s public.approval_settings;
begin
  if r.status = 'pending_start' then
    -- Rule 4: a change counts for runs that start after it, however long this one waited.
    select * into s from public.approval_settings x where x.org_id = r.org_id;
    update public.approval_runs a
       set status = 'running', started_at = now(),
           auto_approve_enabled = coalesce(s.auto_approve_enabled, false),
           auto_approve_max_minor = coalesce(s.auto_approve_max_minor, 0),
           min_confidence = coalesce(s.min_confidence, 0.90),
           currency = coalesce(s.currency, 'USD'),
           sla_hours = coalesce(s.sla_hours, 48)
     where a.id = r.id
    returning * into r;
    perform public.add_audit_entry(r, 'run_started', 'workflow');
  end if;
  return query select r.status, r.sla_hours * 3600;
end;
$$;

create function public.wf_run_state(run uuid, invoice uuid)
returns table (run_status public.approval_run_status, outcome text, rules_decision text, task_id uuid,
               task_status public.approval_task_status, due_at timestamptz, expires_at timestamptz, decision_id uuid, decision text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
    select r.status, r.outcome, r.rules_decision, t.id, t.status, t.due_at, t.expires_at, d.id, d.decision
      from public.approval_runs r
      left join public.approval_tasks t on t.run_id = r.id
      left join public.approval_decisions d on d.task_id = t.id
     where r.id = run and r.invoice_id = invoice;
  if not found then
    raise exception 'not_found';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reading the invoice: spec 003's rules without a person, so without the limit per member
-- ---------------------------------------------------------------------------------------------
-- `step` names the attempt (for example `first:1`, or the outbox id of a repeat request and a number). The same step
-- again returns its reading as it is now, finished or not, and uses up nothing.
create function public.wf_start_extraction(run uuid, invoice uuid, step text)
returns table (extraction_id uuid, extraction_status public.extraction_status, org_id uuid, content_sha256 text, content_type text, size_bytes integer, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  x public.invoice_extractions;
  counted integer;
  today integer;
begin
  if step is null or step !~ '^[a-z0-9][a-z0-9_.:-]{0,99}$' then
    raise exception 'invalid_attempt';
  end if;

  -- Serialize starts per organization, like start_extraction, so the limits hold for both together.
  perform 1 from public.organizations o where o.id = r.org_id for no key update;

  update public.invoice_extractions e
     set status = 'failed', error_code = 'timed_out', finished_at = e.started_at + interval '5 minutes'
   where e.org_id = r.org_id and e.status = 'running' and e.started_at < now() - interval '5 minutes';
  perform public.note_failed_readings(r);

  select * into x from public.invoice_extractions e where e.approval_run_id = r.id and e.attempt = step;
  if found then
    return query
      select x.id, x.status, i.org_id, i.content_sha256, i.content_type, i.size_bytes, i.org_id::text || '/' || i.id::text
        from public.invoices i where i.id = r.invoice_id;
    return;
  end if;

  -- Before the rules have decided, or while a person is being waited for (rule 14). Never in between or afterwards.
  if not ((r.status = 'running' and r.rules_decision is null)
          or (r.status = 'awaiting_human' and exists (select 1 from public.approval_tasks t where t.run_id = r.id and t.status = 'pending'))) then
    raise exception 'not_active';
  end if;

  -- A member's reading, or another step's: over in 5 minutes at the latest, so this is worth trying again.
  select * into x from public.invoice_extractions e where e.invoice_id = r.invoice_id and e.status = 'running';
  if found then
    raise exception 'run_in_progress' using detail = x.id::text;
  end if;
  select count(*) into counted from public.invoice_extractions e
   where e.invoice_id = r.invoice_id
     and not (e.status = 'failed' and e.error_code in ('provider_unavailable', 'provider_quota'));
  if counted >= 3 then
    raise exception 'invoice_run_limit';
  end if;
  select count(*) into today from public.invoice_extractions e
   where e.org_id = r.org_id and e.started_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
  if today >= 50 then
    raise exception 'daily_limit';
  end if;

  insert into public.invoice_extractions (org_id, invoice_id, requested_by, recorded_by, approval_run_id, attempt)
  values (r.org_id, r.invoice_id, null, 'workflow', r.id, step)
  returning * into x;
  perform public.add_audit_entry(r, 'extraction_started', 'workflow', null, jsonb_build_object('extraction_id', x.id));

  return query
    select x.id, x.status, i.org_id, i.content_sha256, i.content_type, i.size_bytes, i.org_id::text || '/' || i.id::text
      from public.invoices i where i.id = r.invoice_id;
end;
$$;

create function public.wf_record_extraction(
  run uuid,
  invoice uuid,
  extraction uuid,
  extracted_vendor_name text,
  extracted_invoice_number text,
  extracted_invoice_date date,
  extracted_due_date date,
  extracted_currency text,
  extracted_total_minor bigint,
  extracted_tax_minor bigint,
  field_confidence jsonb,
  result_confidence numeric,
  result_problems text[],
  used_model text,
  used_prompt_version text,
  used_provider text,
  tokens_in integer,
  tokens_out integer,
  took_ms integer,
  vision boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  x public.invoice_extractions;
  conf jsonb := coalesce(field_confidence, '{}'::jsonb);
begin
  -- A member's reading, or another run's, looks like a missing one: the worker never writes into it.
  select * into x from public.invoice_extractions e
   where e.id = extraction and e.approval_run_id = r.id for update;
  if not found then
    raise exception 'not_found';
  end if;
  if x.status in ('succeeded', 'needs_review') then
    return; -- this step again: the first answer stays
  end if;
  if x.status <> 'running' or x.started_at < now() - interval '5 minutes' then
    raise exception 'already_finished';
  end if;

  -- Every field that has a value has a confidence. The overall one is checked before it is shortened below.
  if (extracted_vendor_name is not null and not conf ? 'vendor_name')
     or (extracted_invoice_number is not null and not conf ? 'invoice_number')
     or (extracted_invoice_date is not null and not conf ? 'invoice_date')
     or (extracted_due_date is not null and not conf ? 'due_date')
     or (extracted_currency is not null and not conf ? 'currency')
     or (extracted_total_minor is not null and not conf ? 'total_minor')
     or (extracted_tax_minor is not null and not conf ? 'tax_minor')
     or result_confidence not between 0 and 1 then
    raise exception 'invalid_result';
  end if;

  begin
    update public.invoice_extractions e
       set status = case when coalesce(cardinality(result_problems), 0) > 0 then 'needs_review' else 'succeeded' end::public.extraction_status,
           finished_at = now(),
           vendor_name = extracted_vendor_name,
           invoice_number = extracted_invoice_number,
           invoice_date = extracted_invoice_date,
           due_date = extracted_due_date,
           currency = extracted_currency,
           total_minor = extracted_total_minor,
           tax_minor = extracted_tax_minor,
           confidence = conf,
           -- Cut, not rounded: 0.8996 must not become 0.900 and pass a floor of 0.90.
           overall_confidence = trunc(result_confidence, 3),
           problems = result_problems,
           model = used_model,
           prompt_version = used_prompt_version,
           provider = used_provider,
           input_tokens = tokens_in,
           output_tokens = tokens_out,
           duration_ms = took_ms,
           used_vision = vision
     where e.id = x.id;
  exception when check_violation or numeric_value_out_of_range or string_data_right_truncation then
    raise exception 'invalid_result';
  end;

  -- From this moment a decision on the older reading is `stale_extraction`. A decided task keeps what was decided on.
  update public.approval_tasks t set extraction_id = x.id where t.run_id = r.id and t.status = 'pending';

  perform public.add_audit_entry(r, 'extraction_finished', 'workflow', null, jsonb_build_object('extraction_id', x.id));
end;
$$;

create function public.wf_fail_extraction(run uuid, invoice uuid, extraction uuid, code text, detail text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  x public.invoice_extractions;
  late boolean;
begin
  if code is null or code not in (
    'file_mismatch', 'file_refused', 'provider_unavailable', 'provider_quota', 'invalid_answer', 'timed_out', 'internal_error') then
    raise exception 'invalid_error_code';
  end if;

  select * into x from public.invoice_extractions e
   where e.id = extraction and e.approval_run_id = r.id for update;
  if not found then
    raise exception 'not_found';
  end if;
  if x.status = 'failed' then
    perform public.note_failed_readings(r);
    return;
  end if;
  if x.status <> 'running' then
    raise exception 'already_finished';
  end if;

  late := x.started_at < now() - interval '5 minutes';
  update public.invoice_extractions e
     set status = 'failed',
         finished_at = case when late then e.started_at + interval '5 minutes' else now() end,
         error_code = case when late then 'timed_out' else code end,
         error_detail = public.clean_extraction_detail(detail)
   where e.id = x.id;
  perform public.note_failed_readings(r);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- rules.v1 (rule 5). Everything is read here; nothing is passed in. Any reason at all means a person.
-- ---------------------------------------------------------------------------------------------
create function public.wf_evaluate_rules(run uuid, invoice uuid)
returns table (decision text, reasons text[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  x public.invoice_extractions;
  why text[] := '{}';
begin
  if r.rules_decision is not null then
    return query select r.rules_decision, r.rules_reasons; -- decided once
    return;
  end if;
  if r.status <> 'running' then
    raise exception 'not_active';
  end if;

  -- The newest reading, whatever became of it: an older good one does not stand in for a failed one.
  select * into x from public.invoice_extractions e where e.invoice_id = r.invoice_id order by e.started_at desc, e.id desc limit 1;

  if r.reopened then
    why := why || 'reopened'::text;
  end if;
  if not r.auto_approve_enabled then
    why := why || 'auto_disabled'::text;
  end if;

  if x.id is null or x.status not in ('succeeded', 'needs_review') then
    why := why || 'extraction_failed'::text;
  else
    if x.recorded_by <> 'workflow' then
      why := why || 'member_recorded'::text;
    end if;
    if x.status <> 'succeeded' or coalesce(cardinality(x.problems), 0) > 0 then
      why := why || 'needs_review'::text;
    end if;
    if public.clean_reason(x.vendor_name) is null then -- also when nothing in it can be seen
      why := why || 'missing_vendor'::text;
    end if;
    if x.total_minor is null then
      why := why || 'missing_total'::text;
    elsif x.total_minor < 0 then
      why := why || 'negative_total'::text;
    elsif x.total_minor = 0 then
      why := why || 'zero_total'::text;
    end if;
    if x.currency is null then
      why := why || 'missing_currency'::text;
    elsif x.currency <> r.currency then
      why := why || 'other_currency'::text; -- no conversion, so the amounts cannot be compared either
    elsif x.total_minor > r.auto_approve_max_minor then
      why := why || 'above_limit'::text;
    end if;
    if coalesce(x.overall_confidence, 0) < r.min_confidence
       or (x.total_minor is not null and coalesce((x.confidence ->> 'total_minor')::numeric, 0) < r.min_confidence)
       or (x.currency is not null and coalesce((x.confidence ->> 'currency')::numeric, 0) < r.min_confidence) then
      why := why || 'low_confidence'::text;
    end if;
  end if;

  update public.approval_runs a
     set rules_version = 'rules.v1',
         rules_decision = case when cardinality(why) = 0 then 'auto_approve' else 'needs_human' end,
         rules_reasons = why,
         rules_extraction_id = x.id,
         rules_decided_at = now()
   where a.id = r.id
  returning * into r;

  perform public.add_audit_entry(r, 'rules_decided', 'rules', null, jsonb_strip_nulls(jsonb_build_object(
    'rules_version', r.rules_version, 'decision', r.rules_decision, 'reasons', to_jsonb(why), 'extraction_id', x.id)));
  return query select r.rules_decision, r.rules_reasons;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The person's task and its clock
-- ---------------------------------------------------------------------------------------------
-- `sla` (seconds) lets tests and demos use a shorter clock; it can never be longer than the organization's.
create function public.wf_create_task(run uuid, invoice uuid, sla integer default null)
returns table (task_id uuid, due_soon_at timestamptz, due_at timestamptz, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  t public.approval_tasks;
  seconds integer := coalesce(sla, r.sla_hours * 3600);
begin
  select * into t from public.approval_tasks a where a.run_id = r.id;
  if not found then
    if r.status <> 'running' or r.rules_decision is distinct from 'needs_human' then
      raise exception 'not_active';
    end if;
    if seconds not between 1 and r.sla_hours * 3600 then
      raise exception 'invalid_sla';
    end if;

    insert into public.approval_tasks (org_id, run_id, invoice_id, extraction_id, created_at, due_at, expires_at)
    values (r.org_id, r.id, r.invoice_id, public.newest_result(r.invoice_id), now(),
            now() + seconds * interval '1 second', now() + 3 * seconds * interval '1 second')
    returning * into t;
    update public.approval_runs a set status = 'awaiting_human' where a.id = r.id;
    update public.invoices i set status = 'awaiting_approval' where i.id = r.invoice_id;
    perform public.add_audit_entry(r, 'task_created', 'workflow', null, jsonb_build_object('task_id', t.id));
  end if;
  return query select t.id, t.created_at + (t.due_at - t.created_at) / 2, t.due_at, t.expires_at;
end;
$$;

-- Both return the task's status, so a decision that came first is noticed. Neither acts before its time.
create function public.wf_escalate(run uuid, invoice uuid)
returns public.approval_task_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  t public.approval_tasks;
begin
  select * into t from public.approval_tasks a where a.run_id = r.id for update;
  if not found then
    raise exception 'not_active';
  end if;
  if t.status = 'pending' and t.escalated_at is null then
    if now() < t.due_at then
      raise exception 'not_due';
    end if;
    update public.approval_tasks a set escalated_at = now() where a.id = t.id;
    perform public.add_audit_entry(r, 'overdue', 'workflow', null, jsonb_build_object('task_id', t.id));
  end if;
  return t.status;
end;
$$;

create function public.wf_expire(run uuid, invoice uuid)
returns public.approval_task_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  t public.approval_tasks;
begin
  select * into t from public.approval_tasks a where a.run_id = r.id for update;
  if not found then
    raise exception 'not_active';
  end if;
  if t.status = 'pending' then
    if now() < t.expires_at then
      raise exception 'not_due';
    end if;
    update public.approval_tasks a set status = 'expired' where a.id = t.id returning * into t;
    perform public.add_audit_entry(r, 'expired', 'workflow', null, jsonb_build_object('task_id', t.id));
  end if;
  return t.status;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The simulated ledger (rules 16 and 17). A `hold` reserves the total, a `post` takes its place, a `release` gives back
-- whichever of the two stands. So what an invoice has in the books is (post, or else hold) minus release.
-- Returns the entry, or null when there is nothing to write.
-- ---------------------------------------------------------------------------------------------
create function public.wf_ledger(run uuid, invoice uuid, entry_kind text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  reading uuid;
  held public.ledger_entries;
  posted public.ledger_entries;
  released public.ledger_entries;
  amount bigint;
  cur text;
  entry uuid;
begin
  if entry_kind is null or entry_kind not in ('hold', 'post', 'release') then
    raise exception 'invalid_kind';
  end if;

  select * into held from public.ledger_entries l where l.run_id = r.id and l.kind = 'hold';
  select * into posted from public.ledger_entries l where l.run_id = r.id and l.kind = 'post';
  select * into released from public.ledger_entries l where l.run_id = r.id and l.kind = 'release';
  entry := case entry_kind when 'hold' then held.id when 'post' then posted.id else released.id end;
  if entry is not null then
    return entry; -- this step again
  end if;
  if r.finished_at is not null then
    raise exception 'already_finished';
  end if;

  if entry_kind = 'release' then
    -- Not while a person may still approve it: their approval could then never be posted. (A run that breaks down is
    -- closed by wf_finalize, which releases in the same step.)
    if r.rules_decision is distinct from 'auto_approve'
       and not exists (select 1 from public.approval_tasks t where t.run_id = r.id and t.status <> 'pending') then
      raise exception 'not_decided';
    end if;
    amount := coalesce(posted.amount_minor, held.amount_minor);
    cur := coalesce(posted.currency, held.currency);
  else
    if released.id is not null then
      raise exception 'already_released';
    end if;
    if r.rules_decision is null then
      raise exception 'not_decided';
    end if;

    if r.rules_decision = 'auto_approve' then
      reading := r.rules_extraction_id;
    elsif entry_kind = 'post' then
      -- Exactly what the person approved, not what was read since.
      select d.extraction_id into reading
        from public.approval_decisions d join public.approval_tasks t on t.id = d.task_id
       where t.run_id = r.id and d.decision = 'approved';
      if not found then
        raise exception 'not_approved';
      end if;
    elsif posted.id is null then
      select t.extraction_id into reading from public.approval_tasks t where t.run_id = r.id;
      if not found then
        reading := public.newest_result(r.invoice_id);
      end if;
    end if;
    select e.total_minor, e.currency into amount, cur from public.invoice_extractions e where e.id = reading;
  end if;

  if amount is null or cur is null or amount < 0 then
    return null;
  end if;

  return public.write_ledger_entry(r, entry_kind, amount, cur);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The end. The worker says how it went; the database agrees only if its own records say the same. `failed` is always
-- possible except after a person's rejection, and tidies up in the same transaction: the open task, a reading still
-- running, and whatever stands in the ledger. So nothing can slip in between, and one call is enough.
-- ---------------------------------------------------------------------------------------------
create function public.wf_finalize(run uuid, invoice uuid, ending text, why text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  t public.approval_tasks;
  final text;
  posted boolean;
  released boolean;
  held boolean;
  open_entry public.ledger_entries;
begin
  if ending is null or ending not in ('approved', 'rejected', 'expired', 'failed') then
    raise exception 'invalid_outcome';
  end if;
  if (ending = 'failed') <> (why is not null) or why not in ('finalize_failed', 'internal_error') then
    raise exception 'invalid_reason';
  end if;

  final := case when ending = 'approved' and r.rules_decision = 'auto_approve' then 'approved_auto' else ending end;
  if r.finished_at is not null then
    if r.outcome = final then
      return r.outcome; -- this step again
    end if;
    raise exception 'already_finished';
  end if;

  select * into t from public.approval_tasks a where a.run_id = r.id for update;
  if (final = 'approved' and t.status is distinct from 'approved')
     or (final = 'rejected' and t.status is distinct from 'rejected')
     or (final = 'expired' and t.status is distinct from 'expired') then
    raise exception 'not_decided';
  end if;
  -- A rejection is final (a failed run could be reopened), and by now nothing can stop the worker from finishing it.
  if ending = 'failed' and t.status = 'rejected' then
    raise exception 'already_decided' using detail = 'rejected';
  end if;

  select coalesce(bool_or(l.kind = 'hold'), false), coalesce(bool_or(l.kind = 'post'), false), coalesce(bool_or(l.kind = 'release'), false)
    into held, posted, released
    from public.ledger_entries l where l.run_id = r.id;
  if ending = 'approved' and (released or not posted) then
    raise exception 'not_posted';
  end if;
  -- Anything but an approval leaves nothing in the books.
  if ending <> 'approved' and (held or posted) and not released then
    if ending <> 'failed' then
      raise exception 'ledger_open';
    end if;
    select * into open_entry from public.ledger_entries l
     where l.run_id = r.id and l.kind = case when posted then 'post' else 'hold' end;
    perform public.write_ledger_entry(r, 'release', open_entry.amount_minor, open_entry.currency);
  end if;

  -- A run that broke down takes its open task with it, so nobody decides on something no one is waiting for.
  if ending = 'failed' then
    update public.approval_tasks a set status = 'expired' where a.id = t.id and a.status = 'pending';
    update public.invoice_extractions e set status = 'failed', error_code = 'internal_error', finished_at = now()
     where e.approval_run_id = r.id and e.status = 'running';
    perform public.note_failed_readings(r);
  end if;

  update public.approval_runs a
     set status = case when ending in ('approved', 'rejected') then 'completed' else 'needs_attention' end::public.approval_run_status,
         finished_at = now(), outcome = final, reason = case ending when 'expired' then 'expired' else why end
   where a.id = r.id
  returning * into r;
  update public.invoices i
     set status = case ending when 'approved' then 'approved' when 'rejected' then 'rejected' else 'needs_attention' end::public.invoice_status
   where i.id = r.invoice_id;

  perform public.add_audit_entry(r, case when ending = 'failed' then 'run_failed' else 'run_finished' end, 'workflow', null,
    jsonb_strip_nulls(jsonb_build_object('outcome', r.outcome, 'reason', r.reason)));
  return r.outcome;
end;
$$;

-- Two things happen without a change of their own: half the time is over, and a reading that was refused before it began.
create function public.wf_note(run uuid, invoice uuid, what text, code text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  t public.approval_tasks;
  last public.audit_log;
begin
  if what = 'due_soon' and code is null then
    select * into t from public.approval_tasks a where a.run_id = r.id;
    if not found then
      raise exception 'not_active';
    end if;
    if t.status <> 'pending' or exists (select 1 from public.audit_log a where a.run_id = r.id and a.event = 'due_soon') then
      return;
    end if;
    if now() < t.created_at + (t.due_at - t.created_at) / 2 then
      raise exception 'not_due';
    end if;
    perform public.add_audit_entry(r, 'due_soon', 'workflow', null, jsonb_build_object('task_id', t.id));
  elsif what = 'extraction_failed' and code in ('run_in_progress', 'invoice_run_limit', 'daily_limit') then
    if r.finished_at is not null then
      raise exception 'not_active';
    end if;
    -- The same note twice in a row is this step again.
    select * into last from public.audit_log a where a.run_id = r.id order by a.id desc limit 1;
    if last.event is distinct from what or last.detail ->> 'code' is distinct from code then
      perform public.add_audit_entry(r, what, 'workflow', null, jsonb_build_object('code', code));
    end if;
  else
    raise exception 'invalid_event';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges: the service role only, and only the wf_* functions
-- ---------------------------------------------------------------------------------------------
revoke all on function
  public.lock_approval_run(uuid, uuid), public.newest_result(uuid), public.write_ledger_entry(public.approval_runs, text, bigint, text),
  public.note_failed_readings(public.approval_runs),
  public.wf_claim_outbox(integer), public.wf_mark_delivered(uuid, text), public.wf_start_run(uuid, uuid), public.wf_run_state(uuid, uuid),
  public.wf_start_extraction(uuid, uuid, text),
  public.wf_record_extraction(uuid, uuid, uuid, text, text, date, date, text, bigint, bigint, jsonb, numeric, text[], text, text, text, integer, integer, integer, boolean),
  public.wf_fail_extraction(uuid, uuid, uuid, text, text), public.wf_evaluate_rules(uuid, uuid), public.wf_create_task(uuid, uuid, integer),
  public.wf_escalate(uuid, uuid), public.wf_expire(uuid, uuid), public.wf_ledger(uuid, uuid, text), public.wf_finalize(uuid, uuid, text, text),
  public.wf_note(uuid, uuid, text, text)
from public, anon, authenticated, service_role;

grant execute on function
  public.wf_claim_outbox(integer), public.wf_mark_delivered(uuid, text), public.wf_start_run(uuid, uuid), public.wf_run_state(uuid, uuid),
  public.wf_start_extraction(uuid, uuid, text),
  public.wf_record_extraction(uuid, uuid, uuid, text, text, date, date, text, bigint, bigint, jsonb, numeric, text[], text, text, text, integer, integer, integer, boolean),
  public.wf_fail_extraction(uuid, uuid, uuid, text, text), public.wf_evaluate_rules(uuid, uuid), public.wf_create_task(uuid, uuid, integer),
  public.wf_escalate(uuid, uuid), public.wf_expire(uuid, uuid), public.wf_ledger(uuid, uuid, text), public.wf_finalize(uuid, uuid, text, text),
  public.wf_note(uuid, uuid, text, text)
to service_role;
