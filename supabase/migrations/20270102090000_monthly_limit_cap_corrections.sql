-- Specs 002 and 004, three decisions of the owner.
--   1. The limit of 200 invoices per organization counts the current calendar month (UTC), not every month together.
--   2. What is approved automatically in one UTC day has a limit in money too.
--   3. An approver, admin or owner can correct the values of an invoice that waits for a decision. The correction is a row
--      of its own in invoice_extractions (`recorded_by = 'person'`): the reading stays as it was, and everything that
--      works on "the values the approver was shown" works on a correction as well.
-- Functions that exist already are repeated in full with only the change described above them.

-- 1 -------------------------------------------------------------------------------------------
-- create_invoice: only the count of invoices changed.
create or replace function public.create_invoice(
  org uuid,
  invoice_file_name text,
  invoice_content_type text,
  invoice_size_bytes integer,
  invoice_sha256 text
)
returns table (invoice_id uuid, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  existing public.invoices;
  used_count integer;
  used_bytes bigint;
  pending_count integer;
  new_id uuid;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Also false for an unknown organization, so it cannot be probed.
  if not public.is_org_member(org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if invoice_file_name is null or char_length(invoice_file_name) not between 1 and 200
     or invoice_content_type is null or invoice_content_type not in ('application/pdf', 'image/png', 'image/jpeg')
     or invoice_size_bytes is null or invoice_size_bytes not between 1 and 4194304
     or invoice_sha256 is null or invoice_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_file';
  end if;

  -- Serialize uploads per organization, so two members uploading at once cannot both pass the checks.
  perform 1 from public.organizations o where o.id = org for no key update;

  -- Uploads that never started storing a file (crash, closed tab) must not hold quota or block the same file
  -- for ever. A stale upload whose file IS stored keeps its row (and so keeps counting towards the limits):
  -- deleting the row would leave the file behind, taking space that nothing accounts for.
  delete from public.invoices i
   where i.org_id = org and i.status = 'uploading' and i.created_at < now() - interval '10 minutes'
     and not exists (
       select 1 from storage.objects o
        where o.bucket_id = 'invoices' and o.name = i.org_id::text || '/' || i.id::text);

  select * into existing from public.invoices i
   where i.org_id = org and i.content_sha256 = invoice_sha256;
  if found then
    -- Point at the first invoice only when it is visible (finished); otherwise the app says "in progress".
    raise exception 'duplicate_invoice'
      using detail = case when existing.status <> 'uploading' then existing.id::text else '' end;
  end if;

  -- Pending rows count towards the limits, so one member must not be able to fill the quota with them.
  select count(*) into pending_count from public.invoices i
   where i.org_id = org and i.uploaded_by = uid and i.status = 'uploading';
  if pending_count >= 5 then
    raise exception 'too_many_pending';
  end if;

  -- The count starts again every month (UTC); the stored bytes never do.
  select count(*) filter (where i.created_at >= (date_trunc('month', now() at time zone 'utc') at time zone 'utc')),
         coalesce(sum(i.size_bytes), 0)
    into used_count, used_bytes
    from public.invoices i where i.org_id = org;
  if used_count >= 200 then
    raise exception 'invoice_limit';
  end if;
  if used_bytes + invoice_size_bytes > 209715200 then
    raise exception 'storage_limit';
  end if;

  insert into public.invoices (org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256)
  values (org, uid, invoice_file_name, invoice_content_type, invoice_size_bytes, invoice_sha256)
  returning id into new_id;

  return query select new_id, org::text || '/' || new_id::text;
end;
$$;

-- 2 -------------------------------------------------------------------------------------------
alter table public.approval_settings
  add column auto_approve_daily_max_minor bigint not null default 0
    check (auto_approve_daily_max_minor between 0 and 1000000000000000);
alter table public.approval_runs
  add column auto_approve_daily_max_minor bigint not null default 0;

-- What the rules approved today, per organization.
create index approval_runs_auto_approved_idx on public.approval_runs (org_id, rules_decided_at) where rules_decision = 'auto_approve';

-- Organizations that exist get a day's amount equal to their limit for one invoice: whatever could be approved
-- automatically before still can, up to that amount a day, until an owner or admin chooses more. (This is a change of their
-- settings, so org_events records it, with no person. Those without such a limit keep 0 and get no entry.) Runs that the rules have not judged yet get the same.
update public.approval_settings set auto_approve_daily_max_minor = auto_approve_max_minor where auto_approve_max_minor > 0;
update public.approval_runs set auto_approve_daily_max_minor = auto_approve_max_minor where rules_decision is null and auto_approve_max_minor > 0;

drop function public.get_approval_settings(uuid);
create function public.get_approval_settings(org uuid)
returns table (auto_approve_enabled boolean, auto_approve_max_minor bigint, auto_approve_daily_max_minor bigint,
               min_confidence numeric, currency text, sla_hours integer, updated_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.is_org_member(org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  return query
    select coalesce(s.auto_approve_enabled, false), coalesce(s.auto_approve_max_minor, 0::bigint),
           coalesce(s.auto_approve_daily_max_minor, 0::bigint), coalesce(s.min_confidence, 0.90),
           coalesce(s.currency, 'USD'), coalesce(s.sla_hours, 48), s.updated_at
      from (select 1) one left join public.approval_settings s on s.org_id = org;
end;
$$;
revoke all on function public.get_approval_settings(uuid) from public, anon;
grant execute on function public.get_approval_settings(uuid) to authenticated;

-- Without the last argument the day's amount stays as it is, so a page from before this change can still save.
drop function public.update_approval_settings(uuid, boolean, bigint, numeric, text, integer);
create function public.update_approval_settings(
  org uuid,
  new_auto_approve_enabled boolean,
  new_auto_approve_max_minor bigint,
  new_min_confidence numeric,
  new_currency text,
  new_sla_hours integer,
  new_auto_approve_daily_max_minor bigint default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  -- Also false for an unknown organization, so it cannot be probed.
  if not public.has_org_role(org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Checked before storing: numeric(3,2) would otherwise round 0.499 up into the allowed range.
  if new_auto_approve_enabled is null
     or new_auto_approve_max_minor is null or new_auto_approve_max_minor not between 0 and 1000000000000000
     or new_auto_approve_daily_max_minor not between 0 and 1000000000000000
     or new_min_confidence is null or new_min_confidence not between 0.50 and 1.00 or new_min_confidence <> round(new_min_confidence, 2)
     or new_currency is null or new_currency !~ '^[A-Z]{3}$'
     or new_sla_hours is null or new_sla_hours not between 1 and 168 then
    raise exception 'invalid_settings';
  end if;

  insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor, auto_approve_daily_max_minor, min_confidence,
      currency, sla_hours, updated_by)
  values (org, new_auto_approve_enabled, new_auto_approve_max_minor, coalesce(new_auto_approve_daily_max_minor, 0), new_min_confidence,
      new_currency, new_sla_hours, uid)
  on conflict (org_id) do update
    set auto_approve_enabled = excluded.auto_approve_enabled,
        auto_approve_max_minor = excluded.auto_approve_max_minor,
        auto_approve_daily_max_minor = coalesce(new_auto_approve_daily_max_minor, approval_settings.auto_approve_daily_max_minor),
        min_confidence = excluded.min_confidence,
        currency = excluded.currency,
        sla_hours = excluded.sla_hours,
        updated_at = now(),
        updated_by = excluded.updated_by;
end;
$$;
revoke all on function public.update_approval_settings(uuid, boolean, bigint, numeric, text, integer, bigint) from public, anon;
grant execute on function public.update_approval_settings(uuid, boolean, bigint, numeric, text, integer, bigint) to authenticated;

-- enqueue_approval_run and wf_start_run: the new setting is copied onto the run like the others.
create or replace function public.enqueue_approval_run(invoice uuid, reopen boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.invoices;
  s public.approval_settings;
  r public.approval_runs;
begin
  select * into inv from public.invoices i where i.id = invoice for update;
  if not found or inv.status = 'uploading' then
    raise exception 'not_found';
  end if;

  select * into r from public.approval_runs a where a.invoice_id = inv.id and a.finished_at is null;
  if found then
    return r.id;
  end if;

  -- A new upload, or an invoice an owner or admin reopens. Nothing else starts a run.
  if inv.status is distinct from (case when reopen then 'needs_attention' else 'uploaded' end)::public.invoice_status then
    raise exception 'not_startable';
  end if;

  select * into s from public.approval_settings x where x.org_id = inv.org_id;

  insert into public.approval_runs (org_id, invoice_id, n, reopened, auto_approve_enabled, auto_approve_max_minor, auto_approve_daily_max_minor,
      min_confidence, currency, sla_hours)
  values (inv.org_id, inv.id,
          (select coalesce(max(a.n), 0) + 1 from public.approval_runs a where a.invoice_id = inv.id),
          reopen,
          coalesce(s.auto_approve_enabled, false), coalesce(s.auto_approve_max_minor, 0),
          coalesce(s.auto_approve_daily_max_minor, 0), coalesce(s.min_confidence, 0.90),
          coalesce(s.currency, 'USD'), coalesce(s.sla_hours, 48))
  returning * into r;

  update public.invoices i set status = 'processing' where i.id = inv.id;

  insert into public.workflow_outbox (org_id, run_id, invoice_id, kind, payload, dedupe_key)
  values (r.org_id, r.id, r.invoice_id, 'start_run', jsonb_build_object('run_id', r.id), 'start_run:' || r.id::text);

  perform public.add_audit_entry(r, case when reopen then 'reopened' else 'run_queued' end,
    case when uid is null then 'system' else 'user' end, uid);
  return r.id;
end;
$$;

create or replace function public.wf_start_run(run uuid, invoice uuid)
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
           auto_approve_daily_max_minor = coalesce(s.auto_approve_daily_max_minor, 0),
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

-- 3 -------------------------------------------------------------------------------------------
alter table public.invoice_extractions
  drop constraint invoice_extractions_recorded_by_check,
  add constraint invoice_extractions_recorded_by_check check (recorded_by in ('member', 'workflow', 'person')),
  -- The values that were on the person's screen: a reading or an earlier correction. Null when nothing had been read.
  add column corrected_from uuid,
  add constraint invoice_extractions_corrected_from_fkey foreign key (corrected_from, invoice_id)
    references public.invoice_extractions (id, invoice_id) deferrable initially deferred,
  drop constraint invoice_extractions_provenance_present,
  add constraint invoice_extractions_provenance_present check (
    status not in ('succeeded', 'needs_review') or recorded_by = 'person'
    or (model is not null and prompt_version is not null and provider is not null)),
  -- A correction has no model behind it and no confidence, and is finished from the start.
  add constraint invoice_extractions_correction_is_a_persons check (
    case when recorded_by = 'person'
      then status = 'succeeded' and confidence is null and overall_confidence is null and model is null and prompt_version is null
           and provider is null and input_tokens is null and output_tokens is null and duration_ms is null and used_vision is null
      else corrected_from is null end);

-- For the foreign key: without it, deleting a reading looks through the whole table.
create index invoice_extractions_corrected_from_idx on public.invoice_extractions (corrected_from) where corrected_from is not null;

comment on column public.invoice_extractions.corrected_from is
  'For a correction (recorded_by = person): the values it was made from. They are never overwritten.';

-- Three questions that several functions ask. A correction is not a reading, so it uses up none of the limits of spec 003.
create function public.counted_readings(invoice uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from public.invoice_extractions e
   where e.invoice_id = invoice and e.recorded_by <> 'person'
     and not (e.status = 'failed' and e.error_code in ('provider_unavailable', 'provider_quota'));
$$;

create function public.readings_today(org uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from public.invoice_extractions e
   where e.org_id = org and e.recorded_by <> 'person'
     and e.started_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
$$;

create function public.is_correction(extraction uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.invoice_extractions e where e.id = extraction and e.recorded_by = 'person');
$$;

revoke all on function public.counted_readings(uuid), public.readings_today(uuid), public.is_correction(uuid)
  from public, anon, authenticated, service_role;

-- newest_result: what a person corrected stands before every reading, also one made later (after the invoice was reopened).
create or replace function public.newest_result(invoice uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select e.id from public.invoice_extractions e
   where e.invoice_id = invoice and e.status in ('succeeded', 'needs_review')
   order by (e.recorded_by = 'person') desc, e.started_at desc, e.id desc limit 1;
$$;

-- start_extraction: only how the readings are counted changed.
create or replace function public.start_extraction(invoice uuid)
returns table (run_id uuid, org_id uuid, content_sha256 text, content_type text, size_bytes integer, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.invoices;
  running_id uuid;
  running_mine integer;
  new_id uuid;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Strangers, unknown ids and pending uploads all look the same. The row is held (`for key share`) until this
  -- transaction ends, so delete_invoice waits for the new run instead of removing the invoice under it.
  select * into inv from public.invoices i where i.id = invoice for key share;
  if not found or inv.status <> 'uploaded' or not public.is_org_member(inv.org_id) then
    raise exception 'not_found';
  end if;

  -- Serialize starts per organization, so two members starting at once cannot both pass the limits.
  perform 1 from public.organizations o where o.id = inv.org_id for no key update;

  -- A run in progress for more than 5 minutes is over: it must not block the limits for ever. It ended when it timed
  -- out, not now.
  update public.invoice_extractions x
     set status = 'failed', error_code = 'timed_out', finished_at = x.started_at + interval '5 minutes'
   where x.org_id = inv.org_id and x.status = 'running' and x.started_at < now() - interval '5 minutes';

  -- Name the running run, so the app can point at it. Only members get this far, and members can read the run anyway.
  select x.id into running_id from public.invoice_extractions x where x.invoice_id = inv.id and x.status = 'running';
  if running_id is not null then
    raise exception 'run_in_progress' using detail = running_id::text;
  end if;

  -- Only fresh runs count (in any organization): a stale one is over, even if nobody has released it yet.
  select count(*) into running_mine from public.invoice_extractions x
   where x.requested_by = uid and x.status = 'running' and x.started_at >= now() - interval '5 minutes';
  if running_mine >= 2 then
    raise exception 'too_many_running';
  end if;

  -- Runs that failed only because the provider was down or out of quota do not use up the three runs.
  if public.counted_readings(inv.id) >= 3 then
    raise exception 'invoice_run_limit';
  end if;

  -- Every run counts towards the day (UTC), whatever happened to it.
  if public.readings_today(inv.org_id) >= 50 then
    raise exception 'daily_limit';
  end if;

  begin
    insert into public.invoice_extractions (org_id, invoice_id, requested_by)
    values (inv.org_id, inv.id, uid)
    returning id into new_id;
  exception when foreign_key_violation then
    -- The invoice (or its organization) was deleted after all: the same answer as a missing invoice.
    raise exception 'not_found';
  end;

  return query select new_id, inv.org_id, inv.content_sha256, inv.content_type, inv.size_bytes,
                      inv.org_id::text || '/' || inv.id::text;
end;
$$;

-- request_reextraction: refused once a person has corrected the values, and the same change of counting.
create or replace function public.request_reextraction(invoice uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.invoices;
  r public.approval_runs;
  shown uuid;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into inv from public.invoices i where i.id = invoice;
  if not found or inv.status = 'uploading' or not public.is_org_member(inv.org_id) then
    raise exception 'not_found';
  end if;

  select * into r from public.approval_runs a where a.invoice_id = inv.id and a.finished_at is null for update;
  if found then
    select t.extraction_id into shown from public.approval_tasks t where t.run_id = r.id and t.status = 'pending';
  end if;
  if not found then
    raise exception 'not_waiting';
  end if;
  -- What a person corrected stands: another reading would be paid for and not shown.
  if public.is_correction(shown) then
    raise exception 'values_corrected';
  end if;

  -- The limits of spec 003 (start_extraction), asked early so the person gets an answer now.
  if exists (select 1 from public.invoice_extractions e
              where e.invoice_id = inv.id and e.status = 'running' and e.started_at >= now() - interval '5 minutes') then
    raise exception 'run_in_progress';
  end if;
  if public.counted_readings(inv.id) >= 3 then
    raise exception 'invoice_run_limit';
  end if;
  if public.readings_today(inv.org_id) >= 50 then
    raise exception 'daily_limit';
  end if;

  -- Already asked: not picked up yet, or picked up in the last 5 minutes with no reading since. After that the request is
  -- taken as lost, so asking again always works in the end.
  if exists (
    select 1 from public.workflow_outbox o
     where o.run_id = r.id and o.kind = 're_extract'
       and (o.delivered_at is null
            or (o.delivered_at > now() - interval '5 minutes'
                and not exists (select 1 from public.invoice_extractions e where e.invoice_id = inv.id and e.started_at >= o.created_at)))
  ) then
    return false;
  end if;

  insert into public.workflow_outbox (org_id, run_id, invoice_id, kind, payload, dedupe_key)
  values (r.org_id, r.id, r.invoice_id, 're_extract', jsonb_build_object('run_id', r.id), 're_extract:' || gen_random_uuid()::text);

  perform public.add_audit_entry(r, 'reextraction_requested', 'user', uid);
  return true;
end;
$$;

-- wf_start_extraction: the same two changes, for a request made before the correction and delivered after it.
create or replace function public.wf_start_extraction(run uuid, invoice uuid, step text)
returns table (extraction_id uuid, extraction_status public.extraction_status, org_id uuid, content_sha256 text, content_type text, size_bytes integer, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  x public.invoice_extractions;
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

  -- Before the rules have decided, or while a person is being waited for (rule 14), unless one has corrected the values.
  -- Never in between or afterwards.
  if not ((r.status = 'running' and r.rules_decision is null)
          or (r.status = 'awaiting_human' and exists (select 1 from public.approval_tasks t where t.run_id = r.id and t.status = 'pending' and not public.is_correction(t.extraction_id)))) then
    raise exception 'not_active';
  end if;

  -- A member's reading, or another step's: over in 5 minutes at the latest, so this is worth trying again.
  select * into x from public.invoice_extractions e where e.invoice_id = r.invoice_id and e.status = 'running';
  if found then
    raise exception 'run_in_progress' using detail = x.id::text;
  end if;
  if public.counted_readings(r.invoice_id) >= 3 then
    raise exception 'invoice_run_limit';
  end if;
  if public.readings_today(r.org_id) >= 50 then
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

-- wf_record_extraction: a reading that was running meanwhile does not replace a correction.
create or replace function public.wf_record_extraction(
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

  -- From this moment a decision on the older reading is `stale_extraction`. A decided task keeps what was decided on,
  -- and one whose values a person corrected while this reading was running keeps the correction.
  update public.approval_tasks t set extraction_id = x.id
   where t.run_id = r.id and t.status = 'pending' and not public.is_correction(t.extraction_id);

  perform public.add_audit_entry(r, 'extraction_finished', 'workflow', null, jsonb_build_object('extraction_id', x.id));
end;
$$;

-- wf_evaluate_rules: the day's limit (2); corrections are left out, and a duplicate is looked for in both the corrected
-- values and what was read (3).
create or replace function public.wf_evaluate_rules(run uuid, invoice uuid)
returns table (decision text, reasons text[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.approval_runs := public.lock_approval_run(run, invoice);
  x public.invoice_extractions;
  why text[] := '{}';
  today timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  approved_today numeric;
begin
  if r.rules_decision is not null then
    return query select r.rules_decision, r.rules_reasons; -- decided once
    return;
  end if;
  if r.status <> 'running' then
    raise exception 'not_active';
  end if;

  -- The newest reading, whatever became of it: an older good one does not stand in for a failed one. What a person
  -- corrected is not a reading and never leads to an automatic approval.
  select * into x from public.invoice_extractions e
   where e.invoice_id = r.invoice_id and e.recorded_by <> 'person'
   order by e.started_at desc, e.id desc limit 1;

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
    -- The same bill scanned twice is a different file, so the upload check cannot see it: the same vendor, number,
    -- total and currency on another invoice that was not rejected goes to a person.
    if exists (
      select 1 from public.invoice_extractions o
        join public.invoices i on i.id = o.invoice_id
       where o.org_id = r.org_id and o.invoice_id <> r.invoice_id and i.status <> 'rejected'
         -- The values that stand, or what was read last: a second scan can repeat the mistake that a person corrected on
         -- the first. A reading that a newer one replaced does not count.
         and (o.id = public.newest_result(o.invoice_id)
              or o.id = (select e.id from public.invoice_extractions e
                          where e.invoice_id = o.invoice_id and e.recorded_by <> 'person' and e.status in ('succeeded', 'needs_review')
                          order by e.started_at desc, e.id desc limit 1))
         and lower(btrim(o.vendor_name)) = lower(btrim(x.vendor_name))
         and lower(btrim(o.invoice_number)) = lower(btrim(x.invoice_number))
         and o.total_minor = x.total_minor and o.currency = x.currency) then
      why := why || 'possible_duplicate'::text;
    end if;
    if coalesce(x.overall_confidence, 0) < r.min_confidence
       or (x.total_minor is not null and coalesce((x.confidence ->> 'total_minor')::numeric, 0) < r.min_confidence)
       or (x.currency is not null and coalesce((x.confidence ->> 'currency')::numeric, 0) < r.min_confidence) then
      why := why || 'low_confidence'::text;
    end if;
  end if;

  -- Last, because only an automatic approval uses up the day's amount. One organization at a time, so that two
  -- invoices judged together cannot both take what is left. Only amounts in the run's own currency can be added up.
  if cardinality(why) = 0 then
    perform pg_advisory_xact_lock(hashtextextended('approval_desk.auto_approved.' || r.org_id::text, 0));
    select coalesce(sum(e.total_minor), 0) into approved_today
      from public.approval_runs a
      join public.invoice_extractions e on e.id = a.rules_extraction_id
     where a.org_id = r.org_id and a.rules_decision = 'auto_approve' and a.rules_decided_at >= today and e.currency = r.currency;
    if approved_today + x.total_minor > r.auto_approve_daily_max_minor then
      why := why || 'above_daily_limit'::text;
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

-- The timeline: a correction, with the names of the changed fields. The values themselves stay out of it.
create or replace function public.valid_audit_detail(detail jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when detail is null or jsonb_typeof(detail) <> 'object' then false
    when octet_length(detail::text) > 2000 then false
    else not exists (
      select 1 from jsonb_each(detail) e
       where e.key <> all (array['task_id', 'extraction_id', 'decision_id', 'ledger_entry_id', 'decision', 'outcome', 'reason',
                                 'reasons', 'code', 'rules_version', 'self_approved', 'reopened', 'fields'])
          or case jsonb_typeof(e.value)
               when 'boolean' then false
               when 'string' then (e.value #>> '{}') !~ '^[a-z0-9][a-z0-9_.-]{0,63}$'
               when 'array' then exists (
                 select 1 from jsonb_array_elements(e.value) a
                  where jsonb_typeof(a) <> 'string' or (a #>> '{}') !~ '^[a-z0-9][a-z0-9_.-]{0,63}$')
               else true
             end)
  end;
$$;

alter table public.audit_log
  drop constraint audit_log_event_check,
  add constraint audit_log_event_check check (event in (
  'run_queued', 'run_started', 'extraction_started', 'extraction_finished', 'extraction_failed', 'rules_decided',
  'task_created', 'due_soon', 'overdue', 'expired', 'decision_made', 'values_corrected', 'reextraction_requested', 'reopened',
  'ledger_hold', 'ledger_post', 'ledger_release', 'compensation', 'run_finished', 'run_failed', 'timeline_truncated'));

-- Records what a person says the invoice says. Who may: those who may approve this invoice, so an uploader who may not
-- approve their own invoice cannot change its amount either. Error codes: not_authenticated, not_found, forbidden,
-- already_decided, stale_extraction, own_invoice, invalid_values, nothing_changed, correction_limit.
create function public.correct_invoice_values(
  task uuid,
  extraction uuid,
  new_vendor_name text,
  new_invoice_number text,
  new_invoice_date date,
  new_due_date date,
  new_currency text,
  new_total_minor bigint,
  new_tax_minor bigint
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  t public.approval_tasks;
  r public.approval_runs;
  shown public.invoice_extractions;
  uploader uuid;
  my_role public.org_role;
  vendor text := public.clean_reason(new_vendor_name);
  bill_number text := public.clean_reason(new_invoice_number);
  last_day date := ((now() at time zone 'utc') + interval '2 years')::date;
  corrected_at timestamptz;
  changed text[];
  new_id uuid;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Strangers and unknown ids look the same.
  select * into t from public.approval_tasks a where a.id = task;
  if not found or not public.is_org_member(t.org_id) then
    raise exception 'not_found';
  end if;

  -- Run first, then task, like decide_approval: a decision and a correction at the same moment cannot mix.
  select * into r from public.approval_runs a where a.id = t.run_id for update;
  select * into t from public.approval_tasks a where a.id = task for update;

  -- Read after the wait: someone removed or demoted meanwhile may not correct.
  my_role := public.org_role_of(t.org_id);
  if my_role is null or my_role not in ('approver', 'admin', 'owner') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if t.status <> 'pending' then
    raise exception 'already_decided' using detail = t.status::text;
  end if;
  if extraction is distinct from t.extraction_id then
    raise exception 'stale_extraction';
  end if;
  select i.uploaded_by into uploader from public.invoices i where i.id = t.invoice_id;
  if uploader is not distinct from uid and my_role <> 'owner' then
    raise exception 'own_invoice';
  end if;

  if char_length(vendor) > 200 or char_length(bill_number) > 100
     or new_invoice_date not between date '1990-01-01' and last_day
     or new_due_date not between date '1990-01-01' and last_day
     or new_due_date < new_invoice_date
     or new_currency !~ '^[A-Z]{3}$'
     or new_total_minor not between 0 and 1000000000000000
     or new_tax_minor not between 0 and 1000000000000000
     or new_tax_minor > new_total_minor
     or (new_currency is null and (new_total_minor is not null or new_tax_minor is not null)) then
    raise exception 'invalid_values';
  end if;

  select * into shown from public.invoice_extractions e where e.id = t.extraction_id;
  changed := array_remove(array[
    case when vendor is distinct from shown.vendor_name then 'vendor_name' end,
    case when bill_number is distinct from shown.invoice_number then 'invoice_number' end,
    case when new_invoice_date is distinct from shown.invoice_date then 'invoice_date' end,
    case when new_due_date is distinct from shown.due_date then 'due_date' end,
    case when new_currency is distinct from shown.currency then 'currency' end,
    case when new_total_minor is distinct from shown.total_minor then 'total_minor' end,
    case when new_tax_minor is distinct from shown.tax_minor then 'tax_minor' end], null);
  if cardinality(changed) = 0 then
    raise exception 'nothing_changed';
  end if;
  if (select count(*) from public.invoice_extractions e where e.invoice_id = t.invoice_id and e.recorded_by = 'person') >= 10 then
    raise exception 'correction_limit';
  end if;

  corrected_at := clock_timestamp(); -- after the wait, so corrections are in the order they were accepted
  insert into public.invoice_extractions (org_id, invoice_id, requested_by, recorded_by, corrected_from, status, started_at, finished_at,
      vendor_name, invoice_number, invoice_date, due_date, currency, total_minor, tax_minor, problems)
  values (t.org_id, t.invoice_id, uid, 'person', t.extraction_id, 'succeeded', corrected_at, corrected_at,
      vendor, bill_number, new_invoice_date, new_due_date, new_currency, new_total_minor, new_tax_minor, '{}')
  returning id into new_id;

  -- From this moment a decision on the earlier values is `stale_extraction`.
  update public.approval_tasks a set extraction_id = new_id where a.id = t.id;

  perform public.add_audit_entry(r, 'values_corrected', 'user', uid, jsonb_build_object('extraction_id', new_id, 'fields', to_jsonb(changed)));
  return new_id;
end;
$$;

revoke all on function public.correct_invoice_values(uuid, uuid, text, text, date, date, text, bigint, bigint) from public, anon;
grant execute on function public.correct_invoice_values(uuid, uuid, text, text, date, date, text, bigint, bigint) to authenticated;

comment on table public.invoice_extractions is
  'Readings by the agent, and corrections by people. Changed only through functions; a result is never overwritten.';
