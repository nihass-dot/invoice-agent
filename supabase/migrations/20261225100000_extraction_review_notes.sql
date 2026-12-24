-- Low-severity review notes from spec 003 T1 (issue #29). No change to the limits or statuses of spec 003.
-- 1. `run_in_progress` names the running run (in the error's detail), so the app can point the person at it.
-- 2. `start_extraction` holds the invoice row while it works, and a delete that still wins the race is reported as
--    `not_found` instead of a raw foreign-key error.
-- 3. `problems` never holds a null or blank reason (the table refuses it; `record_extraction` reports `invalid_result`).
-- 4. `fail_extraction` also strips bidirectional-control and zero-width characters from the detail.
-- 5. A stale run is recorded as finished at `started_at + 5 minutes`, the moment it timed out, not when someone noticed.

-- Characters that can make a short plain detail render as something else: bidirectional controls (U+200E, U+200F,
-- U+202A to U+202E, U+2066 to U+2069, U+061C) and zero-width or invisible characters (U+200B to U+200D, U+2060 to U+2064,
-- U+FEFF). Control characters are removed too, as before.
create function public.clean_extraction_detail(detail text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    left(
      regexp_replace(
        regexp_replace(coalesce(detail, ''), '[[:cntrl:]]', '', 'g'),
        '[' || U&'\200B\200C\200D\200E\200F\202A\202B\202C\202D\202E\2060\2061\2062\2063\2064\2066\2067\2068\2069\061C\FEFF' || ']',
        '', 'g'),
      200),
    '');
$$;

-- Used only inside fail_extraction, which runs as the table owner.
revoke all on function public.clean_extraction_detail(text) from public, anon, authenticated;

-- A reason is a fixed word: never null, never blank (a check constraint cannot hold a subquery, hence the function).
create function public.valid_extraction_problems(problems text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select problems is null
      or not exists (select 1 from unnest(problems) p where p is null or btrim(p) = '');
$$;

revoke all on function public.valid_extraction_problems(text[]) from public, anon, authenticated;

alter table public.invoice_extractions
  add constraint invoice_extractions_problems_present check (public.valid_extraction_problems(problems));

-- ---------------------------------------------------------------------------------------------
-- start_extraction: as before, plus the invoice row lock, the race with a delete and the running run's id
-- ---------------------------------------------------------------------------------------------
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
  counted integer;
  today integer;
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

-- ---------------------------------------------------------------------------------------------
-- fail_extraction: the detail is cleaned by clean_extraction_detail
-- ---------------------------------------------------------------------------------------------
create or replace function public.fail_extraction(run uuid, code text, detail text)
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
         error_detail = public.clean_extraction_detail(detail)
   where x.id = r.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- list_extractions: a stale run is recorded as finished when it timed out
-- ---------------------------------------------------------------------------------------------
create or replace function public.list_extractions(invoice uuid)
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
     set status = 'failed', error_code = 'timed_out', finished_at = x.started_at + interval '5 minutes'
   where x.invoice_id = invoice and x.status = 'running' and x.started_at < now() - interval '5 minutes';

  return query
    select x.* from public.invoice_extractions x where x.invoice_id = invoice order by x.started_at desc, x.id;
end;
$$;
