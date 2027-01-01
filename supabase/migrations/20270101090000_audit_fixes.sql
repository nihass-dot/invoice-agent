-- Fixes from the audit of 2027-01-01.
--   1. Invitations are created only by create_invitation, at most 50 per organization and UTC day.
--   2. An invitation stops working when its sender may no longer send it.
--   3. At most 40 approval runs start per organization and day (was 100): every run needs a reading and only 50
--      readings are allowed a day, so the rest of the 50 is left for another try.
--   4. An upload older than one hour cannot be finished, so the cleanup job cannot delete a finished invoice's file.
--   5. org_events: who changed the approval settings, a role or the member list.

-- 1 -------------------------------------------------------------------------------------------
drop policy invitations_insert on public.invitations;
revoke insert on public.invitations from authenticated;

create index invitations_org_created_idx on public.invitations (org_id, created_at);

create function public.limit_invitations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Only people are limited; a migration or a test setting up data is not.
  if (select auth.uid()) is null then
    return new;
  end if;
  -- One at a time per organization, so parallel calls cannot pass the count together.
  perform pg_advisory_xact_lock(hashtextextended('approval_desk.invitations.' || new.org_id::text, 0));
  if (select count(*) from public.invitations i
       where i.org_id = new.org_id
         and i.created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')) >= 50 then
    raise exception 'invitation_limit';
  end if;
  return new;
end;
$$;

revoke all on function public.limit_invitations() from public, anon, authenticated;

create trigger invitations_daily_limit before insert on public.invitations
  for each row execute function public.limit_invitations();

-- 2 -------------------------------------------------------------------------------------------
-- A trigger rather than a new accept_invitation: the rule then holds for every way a membership is taken up.
create function public.check_invitation_sender()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.memberships m
     where m.org_id = old.org_id and m.user_id = old.invited_by
       and (m.role = 'owner' or (m.role = 'admin' and old.role <> 'owner'))
  ) then
    raise exception 'invitation_revoked';
  end if;
  return new;
end;
$$;

revoke all on function public.check_invitation_sender() from public, anon, authenticated;

-- The failed update rolls back accept_invitation, its new membership included.
create trigger invitations_sender_still_allowed before update of accepted_at on public.invitations
  for each row when (old.accepted_at is null and new.accepted_at is not null)
  execute function public.check_invitation_sender();

-- 4 -------------------------------------------------------------------------------------------
create function public.refuse_late_upload()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.created_at < now() - interval '1 hour' then
    raise exception 'upload_expired';
  end if;
  return new;
end;
$$;

revoke all on function public.refuse_late_upload() from public, anon, authenticated;

create trigger invoices_no_late_finish before update of status on public.invoices
  for each row when (old.status = 'uploading' and new.status <> 'uploading')
  execute function public.refuse_late_upload();

-- 5 -------------------------------------------------------------------------------------------
create table public.org_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  -- No foreign key: rows here never change, also when an account is deleted. Null: not done by a signed-in user.
  actor_id uuid,
  action text not null check (action in ('settings_changed', 'member_added', 'member_role_changed', 'member_removed')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index org_events_org_idx on public.org_events (org_id, id);

alter table public.org_events enable row level security;
revoke all on public.org_events from anon, authenticated;
grant select on public.org_events to authenticated;

create policy org_events_select on public.org_events
  for select to authenticated
  using (public.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));

create trigger org_events_append_only before update or delete on public.org_events
  for each row execute function public.refuse_change();
create trigger org_events_no_truncate before truncate on public.org_events
  for each statement execute function public.refuse_change();

create function public.note_org_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  org uuid := case when tg_op = 'DELETE' then old.org_id else new.org_id end;
  what text;
  facts jsonb;
begin
  -- The organization itself is being deleted: there is nothing left to record against.
  if not exists (select 1 from public.organizations o where o.id = org) then
    return null;
  end if;

  if tg_table_name = 'approval_settings' then
    what := 'settings_changed';
    facts := to_jsonb(new) - 'org_id' - 'updated_at' - 'updated_by';
  elsif tg_op = 'INSERT' then
    what := 'member_added';
    facts := jsonb_build_object('user_id', new.user_id, 'role', new.role);
  elsif tg_op = 'DELETE' then
    what := 'member_removed';
    facts := jsonb_build_object('user_id', old.user_id, 'role', old.role);
  else
    if new.role = old.role then
      return null;
    end if;
    what := 'member_role_changed';
    facts := jsonb_build_object('user_id', new.user_id, 'from', old.role, 'to', new.role);
  end if;

  insert into public.org_events (org_id, actor_id, action, detail) values (org, (select auth.uid()), what, facts);
  return null;
end;
$$;

revoke all on function public.note_org_event() from public, anon, authenticated;

create trigger approval_settings_noted after insert or update on public.approval_settings
  for each row execute function public.note_org_event();
create trigger memberships_noted after insert or delete or update of role on public.memberships
  for each row execute function public.note_org_event();

comment on table public.org_events is 'Append-only: changes to approval settings, roles and members.';

-- 3 -------------------------------------------------------------------------------------------
create or replace function public.wf_claim_outbox(batch integer default 10)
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

  -- One claim at a time, so two relays cannot both count the same starts.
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
         -- Rule 21: a start over the day's 40 stays here until tomorrow. Trying one again is not a new start.
         and (w.id is null or w.place + coalesce(s.n, 0) <= 40)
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
