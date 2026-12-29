-- Spec 004 T2 (2 of 2): approval settings, runs, tasks, decisions, the outbox, the simulated ledger, the audit log, and
-- the functions a signed-in person may call. The functions of the trusted worker (`wf_*`) are task T3.
--
--   get_approval_settings      member: the organization's rules, or the defaults
--   update_approval_settings   owner/admin: changes them (runs that already exist keep their copy)
--   decide_approval            approver/admin/owner: approves or rejects one task, once
--   request_reextraction       member: asks for another reading while a person's decision is awaited
--   reopen_invoice             owner/admin: gives an invoice that needs attention one more human task, once
--   list_approval_tasks        approver/admin/owner: one page (25) of waiting tasks, earliest due first
--   list_timeline              member: everything that happened to one invoice
--   enqueue_approval_run       internal, callable by no client: the run, its outbox row and its audit entry. Nothing
--                              calls it for a new upload yet (task T10 does).
--
-- Nobody writes these tables directly, not even the service role: every change goes through a SECURITY DEFINER
-- function that checks the caller itself. Error codes (message text) are stable: not_authenticated, not_found,
-- forbidden, already_decided, stale_extraction, own_invoice, reason_required, reason_too_long, invalid_decision,
-- missing_total, negative_total, invalid_settings, invalid_page, not_waiting, run_in_progress, invoice_run_limit,
-- daily_limit, not_reopenable; and, inside enqueue_approval_run only, not_startable.

create type public.approval_run_status as enum ('pending_start', 'running', 'awaiting_human', 'completed', 'needs_attention');
create type public.approval_task_status as enum ('pending', 'approved', 'rejected', 'expired');

-- ---------------------------------------------------------------------------------------------
-- Existing tables: what the approval tables lean on
-- ---------------------------------------------------------------------------------------------

-- Every status past 'uploading' is a finished upload.
alter table public.invoices drop constraint invoices_uploaded_at_matches_status;
alter table public.invoices add constraint invoices_uploaded_at_matches_status
  check ((status <> 'uploading') = (uploaded_at is not null));

-- Targets of the composite foreign keys below: a row can never point at another organization's invoice.
alter table public.invoices add constraint invoices_id_org_key unique (id, org_id);
alter table public.invoice_extractions add constraint invoice_extractions_id_invoice_key unique (id, invoice_id);

-- Rule 3: who recorded a result. A member's result is shown, and is never an input to an automatic decision.
alter table public.invoice_extractions
  add column recorded_by text not null default 'member' check (recorded_by in ('member', 'workflow'));

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

-- No row means the defaults (get_approval_settings and enqueue_approval_run apply them).
create table public.approval_settings (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  auto_approve_enabled boolean not null default false,
  auto_approve_max_minor bigint not null default 0 check (auto_approve_max_minor between 0 and 1000000000000000),
  min_confidence numeric(3, 2) not null default 0.90 check (min_confidence between 0.50 and 1.00),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  sla_hours integer not null default 48 check (sla_hours between 1 and 168),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

create table public.approval_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  invoice_id uuid not null,
  -- 1 for the first run of an invoice, 2 for the run after it was reopened.
  n integer not null check (n >= 1),
  status public.approval_run_status not null default 'pending_start',
  -- A reopened invoice goes to a person whatever the rules say (rule 13).
  reopened boolean not null default false,
  -- The settings as they were when the run was created (rule 4).
  auto_approve_enabled boolean not null,
  auto_approve_max_minor bigint not null,
  min_confidence numeric(3, 2) not null,
  currency text not null,
  sla_hours integer not null,
  -- The same for every delivery of the same run, so starting it twice is harmless.
  workflow_id text not null generated always as ('approve-invoice:' || invoice_id::text || ':' || n::text) stored unique,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  outcome text check (outcome in ('approved_auto', 'approved', 'rejected', 'expired', 'failed')),
  -- A fixed word, never text from an invoice or a person.
  reason text check (reason ~ '^[a-z][a-z_]{0,49}$'),
  foreign key (invoice_id, org_id) references public.invoices (id, org_id) on delete cascade,
  unique (invoice_id, n),
  unique (id, invoice_id, org_id),
  constraint approval_runs_finished_matches_status check ((status in ('completed', 'needs_attention')) = (finished_at is not null)),
  constraint approval_runs_outcome_matches_status check ((status in ('completed', 'needs_attention')) = (outcome is not null)),
  constraint approval_runs_started_matches_status check (status <> 'pending_start' or started_at is null)
);

-- Rule 1: at most one active run per invoice. Rule 13: reopened at most once.
create unique index approval_runs_one_active_key on public.approval_runs (invoice_id) where finished_at is null;
create unique index approval_runs_reopened_once_key on public.approval_runs (invoice_id) where reopened;
create index approval_runs_org_created_idx on public.approval_runs (org_id, created_at desc);

create table public.approval_tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  run_id uuid not null,
  invoice_id uuid not null,
  -- What the approver is shown. Null when nothing could be read. A newer reading replaces it (task T3).
  extraction_id uuid,
  status public.approval_task_status not null default 'pending',
  created_at timestamptz not null default now(),
  due_at timestamptz not null,
  escalated_at timestamptz,
  expires_at timestamptz not null,
  foreign key (run_id, invoice_id, org_id) references public.approval_runs (id, invoice_id, org_id) on delete cascade,
  foreign key (extraction_id, invoice_id) references public.invoice_extractions (id, invoice_id)
    deferrable initially deferred, -- a reading in use stays; checked at commit, so deleting an organization works in any order
  unique (run_id),
  unique (id, invoice_id, org_id),
  constraint approval_tasks_deadlines_in_order check (created_at < due_at and due_at < expires_at)
);

create index approval_tasks_queue_idx on public.approval_tasks (org_id, due_at, id) where status = 'pending';
create index approval_tasks_invoice_idx on public.approval_tasks (invoice_id);

create table public.approval_decisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  task_id uuid not null,
  invoice_id uuid not null,
  extraction_id uuid,
  decision text not null check (decision in ('approved', 'rejected')),
  -- The person's own words: plain text, cleaned by clean_reason.
  reason text check (char_length(reason) between 1 and 500),
  -- Kept (as null) if the person's account is deleted: the decision belongs to the organization.
  decided_by uuid references auth.users (id) on delete set null,
  self_approved boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (task_id, invoice_id, org_id) references public.approval_tasks (id, invoice_id, org_id) on delete cascade,
  foreign key (extraction_id, invoice_id) references public.invoice_extractions (id, invoice_id)
    deferrable initially deferred, -- a reading in use stays; checked at commit, so deleting an organization works in any order
  constraint approval_decisions_one_per_task unique (task_id), -- rule 11: the first decision wins
  constraint approval_decisions_rejection_has_reason check (decision <> 'rejected' or reason is not null),
  constraint approval_decisions_self_approved_is_approval check (decision = 'approved' or not self_approved)
);

create index approval_decisions_invoice_idx on public.approval_decisions (invoice_id);

create table public.workflow_outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  run_id uuid not null,
  invoice_id uuid not null,
  kind text not null check (kind in ('start_run', 'signal_decision', 're_extract')),
  -- Ids only (the relay reads everything else from the database again).
  payload jsonb not null,
  dedupe_key text not null unique check (char_length(dedupe_key) <= 200),
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  last_error_code text check (last_error_code ~ '^[a-z][a-z_]{0,49}$'),
  foreign key (run_id, invoice_id, org_id) references public.approval_runs (id, invoice_id, org_id) on delete cascade
);

create index workflow_outbox_undelivered_idx on public.workflow_outbox (created_at) where delivered_at is null;
create index workflow_outbox_run_idx on public.workflow_outbox (run_id);

create table public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  invoice_id uuid not null,
  run_id uuid not null,
  kind text not null check (kind in ('hold', 'post', 'release')),
  amount_minor bigint not null check (amount_minor between 0 and 1000000000000000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  idempotency_key text not null unique check (char_length(idempotency_key) <= 200),
  created_at timestamptz not null default now(),
  foreign key (run_id, invoice_id, org_id) references public.approval_runs (id, invoice_id, org_id) on delete cascade
);

create index ledger_entries_invoice_idx on public.ledger_entries (invoice_id);
create index ledger_entries_run_idx on public.ledger_entries (run_id);

-- What an audit entry may carry: these keys only, and only true/false, ids and fixed words. Free text has no way in,
-- so neither an invoice nor a person can put words into the timeline (rule 19).
create function public.valid_audit_detail(detail jsonb)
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
                                 'reasons', 'code', 'rules_version', 'self_approved', 'reopened'])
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

create table public.audit_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  invoice_id uuid not null,
  run_id uuid not null,
  event text not null check (event in (
    'run_queued', 'run_started', 'extraction_started', 'extraction_finished', 'extraction_failed', 'rules_decided',
    'task_created', 'due_soon', 'overdue', 'expired', 'decision_made', 'reextraction_requested', 'reopened',
    'ledger_hold', 'ledger_post', 'ledger_release', 'compensation', 'run_finished', 'run_failed', 'timeline_truncated')),
  actor_type text not null check (actor_type in ('user', 'workflow', 'rules', 'system')),
  -- Deliberately no foreign key: deleting an account would have to change this row, and rows here never change.
  actor_id uuid,
  detail jsonb not null default '{}'::jsonb check (public.valid_audit_detail(detail)),
  created_at timestamptz not null default now(),
  foreign key (run_id, invoice_id, org_id) references public.approval_runs (id, invoice_id, org_id) on delete cascade,
  constraint audit_log_only_users_have_an_id check (actor_type = 'user' or actor_id is null)
);

create index audit_log_invoice_idx on public.audit_log (invoice_id, id);
create index audit_log_run_idx on public.audit_log (run_id);

-- ---------------------------------------------------------------------------------------------
-- Append-only: the ledger and the audit log refuse update, delete and truncate for every role, the table owner
-- included. The one exception is the organization itself being deleted, which takes its rows with it.
-- ---------------------------------------------------------------------------------------------
create function public.refuse_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.organizations o where o.id = old.org_id) then
    return old;
  end if;
  raise exception 'append_only' using errcode = '42501';
end;
$$;

create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function public.refuse_change();
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function public.refuse_change();
create trigger ledger_entries_append_only before update or delete on public.ledger_entries
  for each row execute function public.refuse_change();
create trigger ledger_entries_no_truncate before truncate on public.ledger_entries
  for each statement execute function public.refuse_change();

-- ---------------------------------------------------------------------------------------------
-- Row level security and privileges on the tables: read only, for everyone
-- ---------------------------------------------------------------------------------------------
alter table public.approval_settings enable row level security;
alter table public.approval_runs enable row level security;
alter table public.approval_tasks enable row level security;
alter table public.approval_decisions enable row level security;
alter table public.workflow_outbox enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.audit_log enable row level security;

revoke all on public.approval_settings, public.approval_runs, public.approval_tasks, public.approval_decisions,
  public.workflow_outbox, public.ledger_entries, public.audit_log from public, anon, authenticated, service_role;
revoke all on sequence public.audit_log_id_seq from public, anon, authenticated, service_role;
grant select on public.approval_settings, public.approval_runs, public.approval_tasks, public.approval_decisions,
  public.workflow_outbox, public.ledger_entries, public.audit_log to authenticated;

create policy approval_settings_select on public.approval_settings
  for select to authenticated using (public.is_org_member(org_id));
create policy approval_runs_select on public.approval_runs
  for select to authenticated using (public.is_org_member(org_id));
create policy approval_tasks_select on public.approval_tasks
  for select to authenticated using (public.is_org_member(org_id));
create policy approval_decisions_select on public.approval_decisions
  for select to authenticated using (public.is_org_member(org_id));
create policy ledger_entries_select on public.ledger_entries
  for select to authenticated using (public.is_org_member(org_id));
create policy audit_log_select on public.audit_log
  for select to authenticated using (public.is_org_member(org_id));
-- "Is the engine keeping up": owners and admins only.
create policy workflow_outbox_select on public.workflow_outbox
  for select to authenticated using (public.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));

-- ---------------------------------------------------------------------------------------------
-- An invoice stays visible in its new statuses. Before, "finished" meant exactly `uploaded`.
-- (Deleting, and starting a spec 003 reading, still need exactly `uploaded`.)
-- ---------------------------------------------------------------------------------------------
alter policy invoices_select on public.invoices
  using (status <> 'uploading' and public.is_org_member(org_id));

-- create_invoice: a duplicate points at the existing invoice in any finished status.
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

  select count(*), coalesce(sum(i.size_bytes), 0) into used_count, used_bytes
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

-- can_read_invoice_object: the file stays readable.
create or replace function public.can_read_invoice_object(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.can_delete_invoice_object(object_name)
      or (
        public.is_org_member(public.invoice_path_org(object_name))
        and exists (
          select 1 from public.invoices i
           where i.id = public.invoice_path_invoice(object_name)
             and i.org_id = public.invoice_path_org(object_name)
             and i.status <> 'uploading')
      );
$$;

-- list_invoices and get_invoice: every finished upload.
create or replace function public.list_invoices(org uuid, page_number integer default 1)
returns table (
  invoice_id uuid,
  file_name text,
  content_type text,
  size_bytes integer,
  uploader_email text,
  uploaded_at timestamptz,
  status public.invoice_status,
  total_count bigint
)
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

  -- An organization holds at most 200 invoices (8 pages); anything far beyond that is a mistake or an attack.
  if page_number is null or page_number < 1 or page_number > 10000 then
    raise exception 'invalid_page';
  end if;

  return query
    select i.id, i.file_name, i.content_type, i.size_bytes, u.email::text, i.uploaded_at, i.status,
           count(*) over ()
      from public.invoices i
      left join auth.users u on u.id = i.uploaded_by
     where i.org_id = org and i.status <> 'uploading'
     order by i.uploaded_at desc, i.id desc
     limit 25 offset (page_number - 1) * 25;
end;
$$;

create or replace function public.get_invoice(invoice uuid)
returns table (
  invoice_id uuid,
  org_id uuid,
  file_name text,
  content_type text,
  size_bytes integer,
  content_sha256 text,
  uploader_email text,
  uploaded_at timestamptz,
  status public.invoice_status
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- No row for a pending upload, an unknown id, or another organization's invoice: all look the same.
  return query
    select i.id, i.org_id, i.file_name, i.content_type, i.size_bytes, i.content_sha256, u.email::text,
           i.uploaded_at, i.status
      from public.invoices i
      left join auth.users u on u.id = i.uploaded_by
     where i.id = invoice and i.status <> 'uploading' and public.is_org_member(i.org_id);
end;
$$;

-- list_extractions: the readings stay visible.
create or replace function public.list_extractions(invoice uuid)
returns setof public.invoice_extractions
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv_org uuid;
begin
  select i.org_id into inv_org from public.invoices i where i.id = invoice and i.status <> 'uploading';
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

-- delete_invoice: the same rules, now safe against a run being queued at the same moment.
create or replace function public.delete_invoice(invoice uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.invoices;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into inv from public.invoices i where i.id = invoice;
  -- Strangers, unknown ids and pending uploads (not invoices yet) all look the same.
  if not found or inv.status = 'uploading' or not public.is_org_member(inv.org_id) then
    raise exception 'not_found';
  end if;

  if not public.has_org_role(inv.org_id, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Wait for a run that is being queued for it right now, then look at the status again.
  select * into inv from public.invoices i where i.id = invoice for update;
  if not found then
    raise exception 'not_found';
  end if;

  -- Once a run exists (spec 004 rule 18) the invoice cannot be deleted.
  if inv.status <> 'uploaded' then
    raise exception 'not_deletable';
  end if;

  delete from public.invoices i where i.id = inv.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Internal helpers: no client can call them
-- ---------------------------------------------------------------------------------------------

-- A person's reason as one plain line: line breaks become spaces, control characters and the invisible characters that
-- can reorder text are removed. U+200C and U+200D stay, because Hindi and other scripts need them. Text with nothing
-- visible in it (only spaces of any kind and joiners) is no reason: null.
create function public.clean_reason(reason text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when regexp_replace(t, '[[:space:]' || U&'\00A0\1680\2000-\200D\2028\2029\202F\205F\2800\3000' || ']', '', 'g') <> '' then t end
    from (select btrim(
    regexp_replace(
      regexp_replace(
        regexp_replace(coalesce(reason, ''), '[\r\n\t]+', ' ', 'g'),
        '[[:cntrl:]]', '', 'g'),
      '[' || U&'\200B\200E\200F\202A\202B\202C\202D\202E\2060\2061\2062\2063\2064\2066\2067\2068\2069\061C\FEFF' || ']',
      '', 'g')) as t) cleaned;
$$;

-- Writes one timeline entry. The caller holds the run's row lock. After 200 entries one last `timeline_truncated` is
-- written and nothing more (rule 21).
create function public.add_audit_entry(run public.approval_runs, what text, actor text, who uuid default null, facts jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  written integer;
begin
  select count(*) into written from public.audit_log a where a.run_id = run.id;
  if written > 200 then
    return;
  end if;
  if written = 200 then
    insert into public.audit_log (org_id, invoice_id, run_id, event, actor_type)
    values (run.org_id, run.invoice_id, run.id, 'timeline_truncated', 'system');
    return;
  end if;
  insert into public.audit_log (org_id, invoice_id, run_id, event, actor_type, actor_id, detail)
  values (run.org_id, run.invoice_id, run.id, what, actor, who, facts);
end;
$$;

-- The run, its outbox row and its audit entry in one transaction. The invoice becomes `processing` at once, so it can no
-- longer be deleted under a run that has not started yet. Asking twice returns the run that is already active.
create function public.enqueue_approval_run(invoice uuid, reopen boolean default false)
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

  insert into public.approval_runs (org_id, invoice_id, n, reopened, auto_approve_enabled, auto_approve_max_minor, min_confidence, currency, sla_hours)
  values (inv.org_id, inv.id,
          (select coalesce(max(a.n), 0) + 1 from public.approval_runs a where a.invoice_id = inv.id),
          reopen,
          coalesce(s.auto_approve_enabled, false), coalesce(s.auto_approve_max_minor, 0), coalesce(s.min_confidence, 0.90),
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

-- ---------------------------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------------------------
create function public.get_approval_settings(org uuid)
returns table (auto_approve_enabled boolean, auto_approve_max_minor bigint, min_confidence numeric, currency text, sla_hours integer, updated_at timestamptz)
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
    select coalesce(s.auto_approve_enabled, false), coalesce(s.auto_approve_max_minor, 0::bigint), coalesce(s.min_confidence, 0.90),
           coalesce(s.currency, 'USD'), coalesce(s.sla_hours, 48), s.updated_at
      from (select 1) one left join public.approval_settings s on s.org_id = org;
end;
$$;

create function public.update_approval_settings(
  org uuid,
  new_auto_approve_enabled boolean,
  new_auto_approve_max_minor bigint,
  new_min_confidence numeric,
  new_currency text,
  new_sla_hours integer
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
     or new_min_confidence is null or new_min_confidence not between 0.50 and 1.00 or new_min_confidence <> round(new_min_confidence, 2)
     or new_currency is null or new_currency !~ '^[A-Z]{3}$'
     or new_sla_hours is null or new_sla_hours not between 1 and 168 then
    raise exception 'invalid_settings';
  end if;

  insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor, min_confidence, currency, sla_hours, updated_by)
  values (org, new_auto_approve_enabled, new_auto_approve_max_minor, new_min_confidence, new_currency, new_sla_hours, uid)
  on conflict (org_id) do update
    set auto_approve_enabled = excluded.auto_approve_enabled,
        auto_approve_max_minor = excluded.auto_approve_max_minor,
        min_confidence = excluded.min_confidence,
        currency = excluded.currency,
        sla_hours = excluded.sla_hours,
        updated_at = now(),
        updated_by = excluded.updated_by;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- decide_approval: the person's own call (rule 12). The workflow only reacts to what is recorded here.
-- ---------------------------------------------------------------------------------------------
create function public.decide_approval(task uuid, decision text, reason text, extraction uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  t public.approval_tasks;
  r public.approval_runs;
  x public.invoice_extractions;
  uploader uuid;
  my_role public.org_role;
  clean text := public.clean_reason(reason);
  is_self boolean;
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

  -- Run first, then task: the order every function uses. Waiting here is what makes two people pressing at once safe.
  select * into r from public.approval_runs a where a.id = t.run_id for update;
  select * into t from public.approval_tasks a where a.id = task for update;

  -- Read after the wait: someone removed or demoted meanwhile may not decide.
  my_role := public.org_role_of(t.org_id);
  if my_role is null or my_role not in ('approver', 'admin', 'owner') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if decision is null or decision not in ('approved', 'rejected') then
    raise exception 'invalid_decision';
  end if;

  -- The status (approved, rejected or expired) is in the detail, so the app can say which.
  if t.status <> 'pending' then
    raise exception 'already_decided' using detail = t.status::text;
  end if;

  -- Rule 9: nobody decides on numbers they did not see. (Both null: nothing could be read, and that is what was shown.)
  if extraction is distinct from t.extraction_id then
    raise exception 'stale_extraction';
  end if;

  if char_length(clean) > 500 then
    raise exception 'reason_too_long';
  end if;

  select i.uploaded_by into uploader from public.invoices i where i.id = t.invoice_id;
  is_self := uploader is not distinct from uid;

  if decision = 'approved' then
    -- Rule 10: only an owner may approve their own upload.
    if is_self and my_role <> 'owner' then
      raise exception 'own_invoice';
    end if;
    select * into x from public.invoice_extractions e where e.id = t.extraction_id;
    if x.total_minor is null or x.currency is null then
      raise exception 'missing_total';
    end if;
    -- A credit note: the simulated ledger can only reserve and post an amount to pay.
    if x.total_minor < 0 then
      raise exception 'negative_total';
    end if;
  elsif clean is null then
    raise exception 'reason_required';
  end if;

  begin
    insert into public.approval_decisions (org_id, task_id, invoice_id, extraction_id, decision, reason, decided_by, self_approved)
    values (t.org_id, t.id, t.invoice_id, t.extraction_id, decision, clean, uid, decision = 'approved' and is_self)
    returning id into new_id;
  exception when unique_violation then
    raise exception 'already_decided';
  end;

  update public.approval_tasks a set status = decision::public.approval_task_status where a.id = t.id;

  insert into public.workflow_outbox (org_id, run_id, invoice_id, kind, payload, dedupe_key)
  values (t.org_id, t.run_id, t.invoice_id, 'signal_decision', jsonb_build_object('run_id', t.run_id, 'decision_id', new_id),
          'signal_decision:' || new_id::text);

  perform public.add_audit_entry(r, 'decision_made', 'user', uid, jsonb_build_object(
    'decision_id', new_id, 'decision', decision, 'self_approved', decision = 'approved' and is_self));
  return new_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- request_reextraction: only asks. The workflow does the reading, and checks the limits again when it starts.
-- Returns false when the same request is already waiting.
-- ---------------------------------------------------------------------------------------------
create function public.request_reextraction(invoice uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.invoices;
  r public.approval_runs;
  counted integer;
  today integer;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into inv from public.invoices i where i.id = invoice;
  if not found or inv.status = 'uploading' or not public.is_org_member(inv.org_id) then
    raise exception 'not_found';
  end if;

  select * into r from public.approval_runs a where a.invoice_id = inv.id and a.finished_at is null for update;
  if not found or not exists (select 1 from public.approval_tasks t where t.run_id = r.id and t.status = 'pending') then
    raise exception 'not_waiting';
  end if;

  -- The limits of spec 003 (start_extraction), asked early so the person gets an answer now.
  if exists (select 1 from public.invoice_extractions e
              where e.invoice_id = inv.id and e.status = 'running' and e.started_at >= now() - interval '5 minutes') then
    raise exception 'run_in_progress';
  end if;
  select count(*) into counted from public.invoice_extractions e
   where e.invoice_id = inv.id and not (e.status = 'failed' and e.error_code in ('provider_unavailable', 'provider_quota'));
  if counted >= 3 then
    raise exception 'invoice_run_limit';
  end if;
  select count(*) into today from public.invoice_extractions e
   where e.org_id = inv.org_id and e.started_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
  if today >= 50 then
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

-- ---------------------------------------------------------------------------------------------
-- reopen_invoice: one more human task for an invoice that needs attention, once
-- ---------------------------------------------------------------------------------------------
create function public.reopen_invoice(invoice uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv public.invoices;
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

  -- Wait for anyone else reopening it, then look again.
  select * into inv from public.invoices i where i.id = invoice for update;
  if inv.status is distinct from 'needs_attention'
     or exists (select 1 from public.approval_runs a where a.invoice_id = inv.id and (a.reopened or a.finished_at is null)) then
    raise exception 'not_reopenable';
  end if;

  return public.enqueue_approval_run(inv.id, true);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------------------------
-- Earliest due first, which also puts every overdue task before the others. An approver's own uploads are listed too
-- (they may reject them); `can_approve` says whether this caller may approve this one.
create function public.list_approval_tasks(org uuid, page_number integer default 1)
returns table (
  task_id uuid,
  invoice_id uuid,
  extraction_id uuid,
  file_name text,
  vendor_name text,
  total_minor bigint,
  currency text,
  uploader_email text,
  created_at timestamptz,
  due_at timestamptz,
  expires_at timestamptz,
  escalated_at timestamptz,
  can_approve boolean,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.has_org_role(org, array['approver', 'admin', 'owner']::public.org_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if page_number is null or page_number < 1 or page_number > 10000 then
    raise exception 'invalid_page';
  end if;

  return query
    select t.id, t.invoice_id, t.extraction_id, i.file_name, e.vendor_name, e.total_minor, e.currency, u.email::text,
           t.created_at, t.due_at, t.expires_at, t.escalated_at,
           e.total_minor is not null and e.total_minor >= 0 and e.currency is not null
             and (i.uploaded_by is distinct from uid or public.org_role_of(org) = 'owner'),
           count(*) over ()
      from public.approval_tasks t
      join public.invoices i on i.id = t.invoice_id
      left join public.invoice_extractions e on e.id = t.extraction_id
      left join auth.users u on u.id = i.uploaded_by
     where t.org_id = org and t.status = 'pending'
     order by t.due_at, t.id
     limit 25 offset (page_number - 1) * 25;
end;
$$;

-- Oldest first. `note` is the only free text: the reason a person typed, from their decision.
create function public.list_timeline(invoice uuid)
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
    select a.id, r.n, a.event, a.actor_type, u.email::text, a.detail, d.reason, a.created_at
      from public.audit_log a
      join public.approval_runs r on r.id = a.run_id
      left join auth.users u on u.id = a.actor_id
      left join public.approval_decisions d on a.event = 'decision_made' and d.invoice_id = a.invoice_id and d.id::text = a.detail ->> 'decision_id'
     where a.invoice_id = invoice and public.is_org_member(a.org_id)
     order by a.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges on functions
-- ---------------------------------------------------------------------------------------------
revoke all on function public.valid_audit_detail(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.refuse_change() from public, anon, authenticated, service_role;
revoke all on function public.clean_reason(text) from public, anon, authenticated, service_role;
revoke all on function public.add_audit_entry(public.approval_runs, text, text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.enqueue_approval_run(uuid, boolean) from public, anon, authenticated, service_role;

revoke all on function public.get_approval_settings(uuid) from public, anon;
revoke all on function public.update_approval_settings(uuid, boolean, bigint, numeric, text, integer) from public, anon;
revoke all on function public.decide_approval(uuid, text, text, uuid) from public, anon;
revoke all on function public.request_reextraction(uuid) from public, anon;
revoke all on function public.reopen_invoice(uuid) from public, anon;
revoke all on function public.list_approval_tasks(uuid, integer) from public, anon;
revoke all on function public.list_timeline(uuid) from public, anon;

grant execute on function public.get_approval_settings(uuid) to authenticated;
grant execute on function public.update_approval_settings(uuid, boolean, bigint, numeric, text, integer) to authenticated;
grant execute on function public.decide_approval(uuid, text, text, uuid) to authenticated;
grant execute on function public.request_reextraction(uuid) to authenticated;
grant execute on function public.reopen_invoice(uuid) to authenticated;
grant execute on function public.list_approval_tasks(uuid, integer) to authenticated;
grant execute on function public.list_timeline(uuid) to authenticated;

comment on table public.audit_log is 'Append-only record of every approval step. The source of an invoice''s timeline.';
comment on table public.ledger_entries is 'Simulated ledger, append-only. No money moves.';
comment on table public.workflow_outbox is 'Work for the workflow relay: written with the change it belongs to, delivered later.';
