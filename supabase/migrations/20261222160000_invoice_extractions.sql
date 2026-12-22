-- Spec 003 T1: runs of the invoice-reading agent.
-- Clients can only read runs of their organizations' invoices. Every change goes through one of four functions that
-- check the caller, the invoice's organization and the limits (spec 003 rules 7 to 9).
-- Plausibility of the extracted values (negative totals, impossible dates...) is judged by the agent service and the
-- app, which pass the reasons in `problems`; the database stores such a result as `needs_review` instead of refusing
-- it, and only refuses what is structurally impossible (see the table checks).

create type public.extraction_status as enum ('running', 'succeeded', 'needs_review', 'failed');

-- The only keys a confidence object may have, each a number from 0 to 1. Null is allowed (no result yet).
create function public.valid_extraction_confidence(conf jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when conf is null then true
    when jsonb_typeof(conf) <> 'object' then false
    else not exists (
      select 1 from jsonb_each(conf) e
       where e.key <> all (array['vendor_name', 'invoice_number', 'invoice_date', 'due_date', 'currency', 'total_minor', 'tax_minor'])
          or case when jsonb_typeof(e.value) = 'number' then not ((e.value #>> '{}')::numeric between 0 and 1) else true end)
  end;
$$;

create table public.invoice_extractions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  -- A run goes with its invoice (delete_invoice, or deleting the organization).
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  -- Kept (as null) if the person's account is deleted: the run belongs to the organization.
  requested_by uuid default auth.uid() references auth.users (id) on delete set null,
  status public.extraction_status not null default 'running',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error_code text,
  -- Short and plain: never raw model output or invoice text beyond 200 characters (fail_extraction cleans it).
  error_detail text,
  -- The result. Every field is optional: what the agent could not find stays null.
  vendor_name text,
  invoice_number text,
  invoice_date date,
  due_date date,
  currency text,
  total_minor bigint,
  tax_minor bigint,
  confidence jsonb,
  overall_confidence numeric(4, 3),
  problems text[],
  -- Provenance.
  model text,
  prompt_version text,
  provider text,
  input_tokens integer,
  output_tokens integer,
  duration_ms integer,
  used_vision boolean,

  constraint invoice_extractions_finished_matches_status check ((status = 'running') = (finished_at is null)),
  constraint invoice_extractions_error_matches_status check (
    (status = 'failed') = (error_code is not null) and (status = 'failed' or error_detail is null)),
  constraint invoice_extractions_error_code_known check (
    error_code is null or error_code in (
      'file_mismatch', 'file_refused', 'provider_unavailable', 'provider_quota', 'invalid_answer', 'timed_out', 'internal_error')),
  constraint invoice_extractions_error_detail_short check (error_detail is null or char_length(error_detail) <= 200),
  -- Only a finished result carries values and provenance.
  constraint invoice_extractions_result_only_when_finished check (
    status in ('succeeded', 'needs_review')
    or (vendor_name is null and invoice_number is null and invoice_date is null and due_date is null and currency is null
        and total_minor is null and tax_minor is null and confidence is null and overall_confidence is null
        and problems is null and model is null and prompt_version is null and provider is null
        and input_tokens is null and output_tokens is null and duration_ms is null and used_vision is null)),
  constraint invoice_extractions_provenance_present check (
    status not in ('succeeded', 'needs_review')
    or (model is not null and prompt_version is not null and provider is not null)),
  -- A result with problems must be reviewed by a person; one without is fine as it stands.
  constraint invoice_extractions_status_matches_problems check (
    (status <> 'succeeded' or coalesce(cardinality(problems), 0) = 0)
    and (status <> 'needs_review' or coalesce(cardinality(problems), 0) >= 1)),
  constraint invoice_extractions_problems_short check (
    problems is null or (cardinality(problems) <= 20 and char_length(array_to_string(problems, ',')) <= 1000)),
  constraint invoice_extractions_vendor_name_length check (vendor_name is null or char_length(vendor_name) between 1 and 200),
  constraint invoice_extractions_invoice_number_length check (invoice_number is null or char_length(invoice_number) between 1 and 100),
  constraint invoice_extractions_currency_format check (currency is null or currency ~ '^[A-Z]{3}$'),
  constraint invoice_extractions_amounts_sane check (
    (total_minor is null or abs(total_minor) <= 1000000000000000) and (tax_minor is null or abs(tax_minor) <= 1000000000000000)),
  constraint invoice_extractions_confidence_valid check (public.valid_extraction_confidence(confidence)),
  constraint invoice_extractions_overall_confidence_range check (overall_confidence is null or overall_confidence between 0 and 1),
  constraint invoice_extractions_provenance_length check (
    char_length(model) <= 100 and char_length(prompt_version) <= 100 and char_length(provider) <= 100),
  constraint invoice_extractions_counts_sane check (
    (input_tokens is null or input_tokens >= 0) and (output_tokens is null or output_tokens >= 0)
    and (duration_ms is null or duration_ms >= 0))
);

-- The history on an invoice page, newest first.
create index invoice_extractions_invoice_idx on public.invoice_extractions (org_id, invoice_id, started_at desc);
-- The daily limit per organization.
create index invoice_extractions_org_started_idx on public.invoice_extractions (org_id, started_at);
-- One run in progress per invoice: the database backs up the function's check.
-- The in-progress count per member.
create index invoice_extractions_running_by_member_idx on public.invoice_extractions (requested_by) where status = 'running';
create unique index invoice_extractions_one_running_key on public.invoice_extractions (invoice_id) where status = 'running';

alter table public.invoice_extractions enable row level security;

revoke all on public.invoice_extractions from anon, authenticated;
grant select on public.invoice_extractions to authenticated;

create policy invoice_extractions_select on public.invoice_extractions
  for select to authenticated
  using (public.is_org_member(org_id));

-- ---------------------------------------------------------------------------------------------
-- start_extraction: checks everything, records a `running` row and returns the facts the agent must verify
-- ---------------------------------------------------------------------------------------------
create function public.start_extraction(invoice uuid)
returns table (run_id uuid, org_id uuid, content_sha256 text, content_type text, size_bytes integer, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.invoices;
  running_mine integer;
  counted integer;
  today integer;
  new_id uuid;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Strangers, unknown ids and pending uploads all look the same.
  select * into inv from public.invoices i where i.id = invoice;
  if not found or inv.status <> 'uploaded' or not public.is_org_member(inv.org_id) then
    raise exception 'not_found';
  end if;

  -- Serialize starts per organization, so two members starting at once cannot both pass the limits.
  perform 1 from public.organizations o where o.id = inv.org_id for no key update;

  -- A run in progress for more than 5 minutes is over: it must not block the limits for ever.
  update public.invoice_extractions x
     set status = 'failed', error_code = 'timed_out', finished_at = now()
   where x.org_id = inv.org_id and x.status = 'running' and x.started_at < now() - interval '5 minutes';

  if exists (select 1 from public.invoice_extractions x where x.invoice_id = inv.id and x.status = 'running') then
    raise exception 'run_in_progress';
  end if;

  -- Only fresh runs count (in any organization): a stale one is over, even if nobody has released it yet.
  select count(*) into running_mine from public.invoice_extractions x
   where x.requested_by = uid and x.status = 'running' and x.started_at >= now() - interval '5 minutes';
  if running_mine >= 2 then
    raise exception 'too_many_running';
  end if;

  -- Runs that failed only because the provider was down or out of quota do not use up the three runs.
  select count(*) into counted from public.invoice_extractions x
   where x.invoice_id = inv.id
     and not (x.status = 'failed' and x.error_code in ('provider_unavailable', 'provider_quota'));
  if counted >= 3 then
    raise exception 'invoice_run_limit';
  end if;

  -- Every run counts towards the day (UTC), whatever happened to it.
  select count(*) into today from public.invoice_extractions x
   where x.org_id = inv.org_id and x.started_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
  if today >= 50 then
    raise exception 'daily_limit';
  end if;

  insert into public.invoice_extractions (org_id, invoice_id, requested_by)
  values (inv.org_id, inv.id, uid)
  returning id into new_id;

  return query select new_id, inv.org_id, inv.content_sha256, inv.content_type, inv.size_bytes,
                      inv.org_id::text || '/' || inv.id::text;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- record_extraction: only the member who started the run, while it is running and still within its 5 minutes
-- ---------------------------------------------------------------------------------------------
create function public.record_extraction(
  run uuid,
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
  uid uuid := (select auth.uid());
  r public.invoice_extractions;
  conf jsonb := coalesce(field_confidence, '{}'::jsonb);
  new_status public.extraction_status;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Someone else's run, an unknown run and a run in another organization all look the same.
  select * into r from public.invoice_extractions x where x.id = run and x.requested_by = uid for update;
  if not found then
    raise exception 'not_found';
  end if;

  if not public.is_org_member(r.org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if r.status <> 'running' or r.started_at < now() - interval '5 minutes' then
    raise exception 'already_finished';
  end if;

  -- Every field that has a value has a confidence.
  if (extracted_vendor_name is not null and not conf ? 'vendor_name')
     or (extracted_invoice_number is not null and not conf ? 'invoice_number')
     or (extracted_invoice_date is not null and not conf ? 'invoice_date')
     or (extracted_due_date is not null and not conf ? 'due_date')
     or (extracted_currency is not null and not conf ? 'currency')
     or (extracted_total_minor is not null and not conf ? 'total_minor')
     or (extracted_tax_minor is not null and not conf ? 'tax_minor') then
    raise exception 'invalid_result';
  end if;

  new_status := case when coalesce(cardinality(result_problems), 0) > 0 then 'needs_review' else 'succeeded' end;

  begin
    update public.invoice_extractions x
       set status = new_status,
           finished_at = now(),
           vendor_name = extracted_vendor_name,
           invoice_number = extracted_invoice_number,
           invoice_date = extracted_invoice_date,
           due_date = extracted_due_date,
           currency = extracted_currency,
           total_minor = extracted_total_minor,
           tax_minor = extracted_tax_minor,
           confidence = conf,
           overall_confidence = result_confidence,
           problems = result_problems,
           model = used_model,
           prompt_version = used_prompt_version,
           provider = used_provider,
           input_tokens = tokens_in,
           output_tokens = tokens_out,
           duration_ms = took_ms,
           used_vision = vision
     where x.id = r.id;
  exception when check_violation or numeric_value_out_of_range or string_data_right_truncation then
    raise exception 'invalid_result';
  end;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- fail_extraction: same caller rules as record_extraction; the detail is cleaned and shortened
-- ---------------------------------------------------------------------------------------------
create function public.fail_extraction(run uuid, code text, detail text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  r public.invoice_extractions;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if code is null or code not in (
    'file_mismatch', 'file_refused', 'provider_unavailable', 'provider_quota', 'invalid_answer', 'timed_out', 'internal_error') then
    raise exception 'invalid_error_code';
  end if;

  select * into r from public.invoice_extractions x where x.id = run and x.requested_by = uid for update;
  if not found then
    raise exception 'not_found';
  end if;

  if not public.is_org_member(r.org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if r.status <> 'running' or r.started_at < now() - interval '5 minutes' then
    raise exception 'already_finished';
  end if;

  update public.invoice_extractions x
     set status = 'failed',
         finished_at = now(),
         error_code = code,
         error_detail = nullif(left(regexp_replace(coalesce(detail, ''), '[[:cntrl:]]', '', 'g'), 200), '')
   where x.id = r.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- list_extractions: an invoice's runs, newest first. Reading is when a stale run is reported as timed out.
-- ---------------------------------------------------------------------------------------------
create function public.list_extractions(invoice uuid)
returns setof public.invoice_extractions
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv_org uuid;
begin
  select i.org_id into inv_org from public.invoices i where i.id = invoice and i.status = 'uploaded';
  -- Not a member (or not signed in), unknown invoice, pending upload: nothing, the same as an empty history.
  if inv_org is null or not public.is_org_member(inv_org) then
    return;
  end if;

  update public.invoice_extractions x
     set status = 'failed', error_code = 'timed_out', finished_at = now()
   where x.invoice_id = invoice and x.status = 'running' and x.started_at < now() - interval '5 minutes';

  return query
    select x.* from public.invoice_extractions x where x.invoice_id = invoice order by x.started_at desc, x.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
revoke all on function public.valid_extraction_confidence(jsonb) from public, anon;
revoke all on function public.start_extraction(uuid) from public, anon;
revoke all on function public.record_extraction(uuid, text, text, date, date, text, bigint, bigint, jsonb, numeric, text[], text, text, text, integer, integer, integer, boolean) from public, anon;
revoke all on function public.fail_extraction(uuid, text, text) from public, anon;
revoke all on function public.list_extractions(uuid) from public, anon;

grant execute on function public.valid_extraction_confidence(jsonb) to authenticated;
grant execute on function public.start_extraction(uuid) to authenticated;
grant execute on function public.record_extraction(uuid, text, text, date, date, text, bigint, bigint, jsonb, numeric, text[], text, text, text, integer, integer, integer, boolean) to authenticated;
grant execute on function public.fail_extraction(uuid, text, text) to authenticated;
grant execute on function public.list_extractions(uuid) to authenticated;

comment on table public.invoice_extractions is
  'Runs of the invoice-reading agent. Changed only through start_extraction, record_extraction, fail_extraction and list_extractions (stale runs).';
