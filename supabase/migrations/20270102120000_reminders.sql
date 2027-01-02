-- Spec 004 rule 25: email reminders for approvals that are due soon or overdue.
--
--   wf_claim_reminders   the emails to send now, each lent for five minutes; at most `daily_cap` new ones per UTC day
--   wf_mark_reminder     an email was accepted by the provider, or certainly was not
--
-- Only the service role can call them, and the workflow does not know about them: waiting approvals stay as they are.
-- An email that may already have left is tried again only under the same id, which the provider refuses to send twice for
-- 30 minutes, and never after 25. So a person gets it once, or in a long outage not at all, but never twice.
--
-- Error codes (message text): invalid_batch, invalid_cap, invalid_result, not_found.

-- One email to one person about one organization. No address and no text is kept.
create table public.reminder_emails (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  available_at timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  finished_at timestamptz,
  outcome text check (outcome in ('sent', 'not_sent', 'not_needed', 'gave_up')),
  unique (id, org_id, user_id),
  constraint reminder_emails_outcome_matches_finished check ((finished_at is null) = (outcome is null))
);

create index reminder_emails_unfinished_idx on public.reminder_emails (available_at) where finished_at is null;
create index reminder_emails_person_idx on public.reminder_emails (user_id, org_id, created_at);
create index reminder_emails_org_idx on public.reminder_emails (org_id);
create index reminder_emails_created_idx on public.reminder_emails (created_at);

-- What an email was about. The key is the promise: one reminder per task, person and kind.
create table public.reminder_tasks (
  task_id uuid not null references public.approval_tasks (id) on delete cascade,
  user_id uuid not null,
  kind text not null check (kind in ('due_soon', 'overdue')),
  org_id uuid not null,
  email_id uuid not null,
  primary key (task_id, user_id, kind),
  foreign key (email_id, org_id, user_id) references public.reminder_emails (id, org_id, user_id) on delete cascade
);

create index reminder_tasks_email_idx on public.reminder_tasks (email_id, org_id, user_id);

alter table public.reminder_emails enable row level security;
alter table public.reminder_tasks enable row level security;
revoke all on public.reminder_emails, public.reminder_tasks from public, anon, authenticated, service_role;
grant select on public.reminder_emails, public.reminder_tasks to authenticated;

-- A person sees their own, in organizations they still belong to.
create policy reminder_emails_select on public.reminder_emails
  for select to authenticated using (user_id = (select auth.uid()) and public.is_org_member(org_id));
create policy reminder_tasks_select on public.reminder_tasks
  for select to authenticated using (user_id = (select auth.uid()) and public.is_org_member(org_id));

-- Internal: who should hear about which task at this moment. The same people decide_approval lets approve it, so nobody
-- is reminded of their own upload unless they are an owner.
create function public.reminder_candidates()
returns table (org_id uuid, user_id uuid, task_id uuid, kind text, due_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select t.org_id, m.user_id, t.id, case when now() >= t.due_at then 'overdue' else 'due_soon' end, t.due_at
    from public.approval_tasks t
    join public.invoices i on i.id = t.invoice_id
    join public.memberships m on m.org_id = t.org_id and m.role in ('approver', 'admin', 'owner')
    join auth.users u on u.id = m.user_id
   where t.status = 'pending'
     and now() >= t.created_at + (t.due_at - t.created_at) / 2 -- as in wf_create_task
     and now() < t.expires_at
     and (i.uploaded_by is distinct from m.user_id or m.role = 'owner')
     and u.email <> '' and u.email_confirmed_at is not null
     and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now());
$$;

create function public.wf_claim_reminders(batch integer default 10, daily_cap integer default 200)
returns table (email_id uuid, recipient text, organization_name text, organization_slug text, waiting integer, overdue integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  today timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  room integer;
  used_by_all integer;
  used_by_org integer;
  person record;
  new_id uuid;
begin
  if batch is null or batch not between 1 and 50 then
    raise exception 'invalid_batch';
  end if;
  if daily_cap is null or daily_cap not between 1 and 100000 then
    raise exception 'invalid_cap';
  end if;

  -- One claim at a time, so two bridges cannot both count the same room under the cap.
  perform pg_advisory_xact_lock(hashtextextended('approval_desk.wf_claim_reminders', 0));

  -- A task lives at most 21 days, so nothing this old is needed to avoid a second email.
  delete from public.reminder_emails e where e.created_at < now() - interval '60 days';

  -- It may have arrived, and the provider will soon have forgotten its id.
  update public.reminder_emails e set finished_at = now(), outcome = 'gave_up'
   where e.finished_at is null and e.created_at < now() - interval '25 minutes';

  -- Decided meanwhile, or the person may no longer decide.
  update public.reminder_emails e set finished_at = now(), outcome = 'not_needed'
   where e.finished_at is null and e.available_at <= now()
     and not exists (
       select 1 from public.reminder_tasks r join public.reminder_candidates() c on c.task_id = r.task_id and c.user_id = r.user_id
        where r.email_id = e.id);

  select batch - count(*) into room from public.reminder_emails e where e.finished_at is null and e.available_at <= now();

  for person in
    select c.org_id, c.user_id from public.reminder_candidates() c
     where not exists (select 1 from public.reminder_tasks r where r.task_id = c.task_id and r.user_id = c.user_id and r.kind = c.kind)
       -- Tasks that come due one after the other share the next email.
       and not exists (select 1 from public.reminder_emails e
                        where e.user_id = c.user_id and e.org_id = c.org_id and e.created_at > now() - interval '1 hour')
       -- An address the provider keeps refusing is left alone for a day: refusals do not count under the cap.
       and (select count(*) from public.reminder_emails e
             where e.user_id = c.user_id and e.outcome = 'not_sent' and e.created_at > now() - interval '24 hours') < 3
     group by c.org_id, c.user_id
     order by min(c.due_at), c.org_id, c.user_id
  loop
    exit when room <= 0;
    select count(*), count(*) filter (where e.org_id = person.org_id) into used_by_all, used_by_org
      from public.reminder_emails e where e.created_at >= today and e.outcome is distinct from 'not_sent';
    exit when used_by_all >= daily_cap;
    -- One organization cannot use up the day for all others.
    continue when used_by_org >= greatest(1, daily_cap / 4);

    insert into public.reminder_emails (org_id, user_id) values (person.org_id, person.user_id) returning id into new_id;
    insert into public.reminder_tasks (task_id, user_id, kind, org_id, email_id)
    select c.task_id, c.user_id, c.kind, c.org_id, new_id from public.reminder_candidates() c
     where c.org_id = person.org_id and c.user_id = person.user_id
       and not exists (select 1 from public.reminder_tasks r where r.task_id = c.task_id and r.user_id = c.user_id and r.kind = c.kind);
    room := room - 1;
  end loop;

  return query
    with claimed as (
      update public.reminder_emails e
         set attempts = e.attempts + 1, available_at = now() + interval '5 minutes'
       where e.id in (select w.id from public.reminder_emails w
                       where w.finished_at is null and w.available_at <= now()
                       order by w.created_at, w.id limit batch)
      returning e.id, e.org_id, e.user_id
    )
    select m.id, u.email::text, coalesce(public.clean_reason(o.name), ''), o.slug,
           count(*)::integer, (count(*) filter (where c.kind = 'overdue'))::integer
      from claimed m
      join public.organizations o on o.id = m.org_id
      join auth.users u on u.id = m.user_id
      join public.reminder_tasks r on r.email_id = m.id
      join public.reminder_candidates() c on c.task_id = r.task_id and c.user_id = r.user_id
     group by m.id, u.email, o.name, o.slug
     order by m.id;
end;
$$;

-- `sent`, or `not_sent`: the provider certainly refused it, so its tasks may be in a later email. When nobody can tell,
-- nothing is called, and the email is lent out again.
create function public.wf_mark_reminder(email uuid, result text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tries integer;
begin
  if result is null or result not in ('sent', 'not_sent') then
    raise exception 'invalid_result';
  end if;

  update public.reminder_emails e set finished_at = now(), outcome = result
   where e.id = email and e.finished_at is null
  returning e.attempts into tries;
  if not found then
    if not exists (select 1 from public.reminder_emails e where e.id = email) then
      raise exception 'not_found';
    end if;
    return;
  end if;

  -- After an earlier try that nobody could tell about, the email may have arrived: its tasks stay reminded.
  if result = 'not_sent' and tries = 1 then
    delete from public.reminder_tasks r where r.email_id = email;
  end if;
end;
$$;

revoke all on function public.reminder_candidates() from public, anon, authenticated, service_role;
revoke all on function public.wf_claim_reminders(integer, integer), public.wf_mark_reminder(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.wf_claim_reminders(integer, integer), public.wf_mark_reminder(uuid, text) to service_role;
