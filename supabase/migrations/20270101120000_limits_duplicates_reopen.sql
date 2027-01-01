-- Spec 001, 002, 004: free-tier limits, probable duplicates, and reopening with a reason.

-- A user creates at most 2 organizations (was 10): each may hold 200 MB, and the free plan holds 1 GB in all.
-- Organizations made before this stay.
create or replace function public.create_organization(org_name text)
returns public.organizations
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  clean_name text := btrim(org_name);
  base_slug text;
  candidate text;
  org public.organizations;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if clean_name is null or char_length(clean_name) not between 2 and 60 then
    raise exception 'invalid_organization_name';
  end if;

  -- Bound how many organizations one user can create (see the comment above this function).
  if (select count(*) from public.organizations where created_by = uid) >= 2 then
    raise exception 'organization_limit_reached';
  end if;

  -- Truncate first, then trim hyphens again: cutting at 40 characters can land on a hyphen,
  -- which the slug CHECK rejects (and would turn "-" + suffix into a double hyphen).
  base_slug := btrim(left(btrim(regexp_replace(lower(clean_name), '[^a-z0-9]+', '-', 'g'), '-'), 40), '-');
  if base_slug = '' then
    base_slug := 'workspace';
  end if;

  candidate := base_slug;
  if candidate = any (public.reserved_org_slugs()) then
    candidate := base_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  end if;

  loop
    begin
      insert into public.organizations (name, slug, created_by)
      values (clean_name, candidate, uid)
      returning * into org;
      exit;
    exception when unique_violation then
      candidate := base_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
    end;
  end loop;

  insert into public.memberships (org_id, user_id, role) values (org.id, uid, 'owner');

  return org;
end;
$$;

-- All organizations together hold at most 900 MB. Two uploads at the same moment can pass together, which the
-- margin below 1 GB absorbs.
create function public.refuse_upload_when_full()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select coalesce(sum(i.size_bytes), 0) from public.invoices i) + new.size_bytes > 943718400 then
    raise exception 'storage_full';
  end if;
  return new;
end;
$$;
revoke all on function public.refuse_upload_when_full() from public, anon, authenticated, service_role;
create trigger invoices_total_storage before insert on public.invoices
  for each row execute function public.refuse_upload_when_full();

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
    -- The same bill scanned twice is a different file, so the upload check cannot see it: the same vendor, number,
    -- total and currency on another invoice that was not rejected goes to a person.
    if exists (
      select 1 from public.invoice_extractions o
        join public.invoices i on i.id = o.invoice_id
       where o.org_id = r.org_id and o.invoice_id <> r.invoice_id and i.status <> 'rejected'
         and o.id = public.newest_result(o.invoice_id) -- a reading that a newer one replaced does not count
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

-- Why an invoice was opened again, in the person's own words. Shown on the timeline.
alter table public.approval_runs
  add column reopen_reason text check (char_length(reopen_reason) between 1 and 500);

-- Owner or admin for an invoice that needs attention; only an owner for a rejected one, with a reason. Once either way.
drop function public.reopen_invoice(uuid);
create function public.reopen_invoice(invoice uuid, reason text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv public.invoices;
  why text := public.clean_reason(reason);
  r uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into inv from public.invoices i where i.id = invoice;
  if not found or inv.status = 'uploading' or not public.is_org_member(inv.org_id) then
    raise exception 'not_found';
  end if;
  if not public.has_org_role(inv.org_id, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if char_length(why) > 500 then
    raise exception 'reason_too_long';
  end if;

  -- Wait for anyone else reopening it, then look again.
  select * into inv from public.invoices i where i.id = invoice for update;
  if inv.status not in ('needs_attention', 'rejected')
     or exists (select 1 from public.approval_runs a where a.invoice_id = inv.id and (a.reopened or a.finished_at is null)) then
    raise exception 'not_reopenable';
  end if;
  if inv.status = 'rejected' then
    if not public.has_org_role(inv.org_id, array['owner']::public.org_role[]) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    if why is null then
      raise exception 'reason_required';
    end if;
    -- The one status from which a run is not started otherwise.
    update public.invoices i set status = 'needs_attention' where i.id = inv.id;
  end if;

  r := public.enqueue_approval_run(inv.id, true);
  update public.approval_runs a set reopen_reason = why where a.id = r;
  return r;
end;
$$;
revoke all on function public.reopen_invoice(uuid, text) from public, anon;
grant execute on function public.reopen_invoice(uuid, text) to authenticated;

create or replace function public.list_timeline(invoice uuid)
returns table (entry_id bigint, run_number integer, event text, actor_type text, actor_email text, detail jsonb, note text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Another organization's invoice and an unknown id both give an empty timeline.
  return query
    select a.id, r.n, a.event, a.actor_type, u.email::text, a.detail, coalesce(d.reason, case when a.event = 'reopened' then r.reopen_reason end), a.created_at
      from public.audit_log a
      join public.approval_runs r on r.id = a.run_id
      left join auth.users u on u.id = a.actor_id
      left join public.approval_decisions d on a.event = 'decision_made' and d.invoice_id = a.invoice_id and d.id::text = a.detail ->> 'decision_id'
     where a.invoice_id = invoice and public.is_org_member(a.org_id)
     order by a.id;
end;
$$;
