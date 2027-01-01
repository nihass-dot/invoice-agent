-- Spec 004 rule 25: email reminders. Who gets one, once, the cap, retries, and who may see or call what.
-- Inside a test time stands still, so the rows are moved instead.
begin;
select plan(44);

-- o owner, a admin, p approver, q approver, m member, n approver without a confirmed address; z owner of another organization
create function pg_temp.u(who text) returns uuid language sql immutable as $$ select ('2800a0a0-0000-0000-0000-' || lpad(to_hex(ascii(who)), 12, '0'))::uuid $$;
create function pg_temp.org(n int) returns uuid language sql immutable as $$ select ('2800b0b0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.i(n int) returns uuid language sql immutable as $$ select ('2800c0c0-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
select tests.create_user(pg_temp.u(w), w || '-remind@example.com', w <> 'n') from unnest(array['o', 'a', 'p', 'q', 'm', 'n', 'z']) w;
insert into public.organizations (id, name, slug, created_by) values
  (pg_temp.org(1), 'Remind' || chr(10) || 'One', 'remind-one', pg_temp.u('o')), (pg_temp.org(2), 'Remind Two', 'remind-two', pg_temp.u('z'));
insert into public.memberships (org_id, user_id, role) values
  (pg_temp.org(1), pg_temp.u('o'), 'owner'), (pg_temp.org(1), pg_temp.u('p'), 'approver'), (pg_temp.org(1), pg_temp.u('m'), 'member'),
  (pg_temp.org(1), pg_temp.u('n'), 'approver'), (pg_temp.org(2), pg_temp.u('z'), 'owner');
-- Whatever waits in the local database already is not part of this.
update public.approval_tasks set status = 'expired' where status = 'pending';

-- A waiting task, `age` hours into its 48.
create function pg_temp.task(n int, o int, uploader text, age int) returns uuid language plpgsql as $$
declare r uuid; t uuid;
begin
  insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
  values (pg_temp.i(n), pg_temp.org(o), pg_temp.u(uploader), 'file.pdf', 'application/pdf', 1000, encode(sha256(convert_to('remind' || n, 'UTF8')), 'hex'), 'uploaded', now());
  r := public.enqueue_approval_run(pg_temp.i(n));
  perform public.wf_start_run(r, pg_temp.i(n));
  perform public.wf_evaluate_rules(r, pg_temp.i(n));
  select c.task_id into t from public.wf_create_task(r, pg_temp.i(n)) c;
  perform pg_temp.age(n, age);
  return t;
end;
$$;
create function pg_temp.age(n int, hours int) returns void language sql as $$
  update public.approval_tasks set created_at = now() - hours * interval '1 hour', due_at = now() + (48 - hours) * interval '1 hour', expires_at = now() + (144 - hours) * interval '1 hour'
   where invoice_id = pg_temp.i(n);
$$;
-- "person:waiting:overdue" of each email claimed, by person.
create function pg_temp.claimed(cap int default 200, batch int default 50) returns text language sql as $$
  select coalesce(string_agg(split_part(c.recipient, '-', 1) || ':' || c.waiting || ':' || c.overdue, ' ' order by c.recipient), '') from public.wf_claim_reminders(batch, cap) c;
$$;
create function pg_temp.later(wait interval) returns void language sql as $$
  update public.reminder_emails set created_at = created_at - wait, available_at = available_at - wait;
$$;
create function pg_temp.mark_all(result text) returns void language sql as $$
  select public.wf_mark_reminder(e.id, result) from public.reminder_emails e where e.finished_at is null;
$$;
create function pg_temp.outcomes() returns text language sql as $$
  select coalesce(string_agg(x.o || ':' || x.n, ' ' order by x.o), '') from (select coalesce(outcome, 'open') as o, count(*) as n from public.reminder_emails group by 1) x;
$$;
create function pg_temp.forget() returns void language sql as $$ delete from public.reminder_emails; $$;

-- When
select pg_temp.task(1, 1, 'm', 23);
select is(pg_temp.claimed(), '', 'nothing before half the time has passed');
select pg_temp.age(1, 24);
select results_eq(
  $$select recipient, organization_name, organization_slug, waiting, overdue from public.wf_claim_reminders() order by recipient$$,
  $$values ('o-remind@example.com', 'Remind One', 'remind-one', 1, 0), ('p-remind@example.com', 'Remind One', 'remind-one', 1, 0)$$,
  'at half time the owner and the approver, with the organization in one line; no member and no unconfirmed address');
select is(pg_temp.claimed(), '', 'not handed out twice');
select pg_temp.mark_all('sent');
select pg_temp.later('3 hours');
select is(pg_temp.claimed(), '', 'nor again later: once per task');
select pg_temp.age(1, 48);
select is(pg_temp.claimed(), 'o:1:1 p:1:1', 'once more when it is overdue');
select pg_temp.mark_all('sent');
select pg_temp.later('3 hours');
select is(pg_temp.claimed(), '', 'and that only once too');
select is(pg_temp.outcomes(), 'sent:4', 'four emails in all');
select pg_temp.forget();
select pg_temp.age(1, 144);
select is(pg_temp.claimed(), '', 'nothing when the time to decide is over');

-- Who
select pg_temp.task(2, 1, 'p', 30);
select is(pg_temp.claimed(), 'o:1:0', 'an approver is not reminded of their own upload');
select pg_temp.forget();
select pg_temp.task(3, 1, 'o', 50);
select is(pg_temp.claimed(), 'o:2:1 p:1:1', 'an owner is, because an owner may approve it; each person gets their own count');
select pg_temp.forget();
update public.approval_tasks set status = 'rejected' where invoice_id in (pg_temp.i(2), pg_temp.i(3));
select is(pg_temp.claimed(), '', 'nothing about what is decided');

-- One email for several tasks
select pg_temp.task(4, 1, 'm', 30), pg_temp.task(5, 1, 'm', 30);
select is(pg_temp.claimed(), 'o:2:0 p:2:0', 'two invoices, one email each');
select pg_temp.mark_all('sent');
select pg_temp.task(6, 1, 'm', 30);
select is(pg_temp.claimed(), '', 'the next one waits for the next email');
select pg_temp.later('61 minutes');
select is(pg_temp.claimed(), 'o:1:0 p:1:0', 'which comes an hour later and names only the new one');
select pg_temp.forget();

-- A crash or an outage
select is(pg_temp.claimed(), 'o:3:0 p:3:0', 'three wait');
create temp table first_ids as select id from public.reminder_emails;
select pg_temp.later('4 minutes');
select is(pg_temp.claimed(), '', 'an email is lent for five minutes');
select pg_temp.later('1 minute');
select is(pg_temp.claimed(), 'o:3:0 p:3:0', 'not marked: handed out again');
select is((select count(*)::int from public.reminder_emails e join first_ids f using (id)), 2, 'under the same ids, which the provider sends once');
select is((select count(*)::int from public.reminder_emails), 2, 'and no others');
delete from public.memberships where user_id = pg_temp.u('p');
update public.approval_tasks set status = 'approved' where invoice_id = pg_temp.i(4);
select pg_temp.later('5 minutes');
select is(pg_temp.claimed(), 'o:2:0', 'somebody removed meanwhile gets none, and what was decided meanwhile is not counted');
select is(pg_temp.outcomes(), 'not_needed:1 open:1', 'the other one is closed');
select pg_temp.later('16 minutes');
select is(pg_temp.claimed(), '', 'after 25 minutes it is not tried again, because the provider forgets the id after 30');
select is(pg_temp.outcomes(), 'gave_up:1 not_needed:1', 'given up');
select pg_temp.later('2 hours');
select is(pg_temp.claimed(), '', 'nor replaced by a new one: it may have arrived');
select pg_temp.forget();

-- The provider said no
select is(pg_temp.claimed(), 'o:2:0', 'again two wait');
select pg_temp.mark_all('not_sent');
select is(pg_temp.claimed(), '', 'certainly not sent: not at once');
select pg_temp.later('61 minutes');
select is(pg_temp.claimed(), 'o:2:0', 'but in a new email an hour later');
select pg_temp.later('5 minutes');
select pg_temp.claimed();
select pg_temp.mark_all('not_sent');
select pg_temp.later('61 minutes');
select is(pg_temp.claimed(), '', 'unless an earlier try may have arrived');
select lives_ok($$select public.wf_mark_reminder(id, 'sent') from public.reminder_emails$$, 'marking a finished one again changes nothing');
select is(pg_temp.outcomes(), 'not_sent:2', 'as it was');
select pg_temp.forget();

select pg_temp.claimed(), pg_temp.mark_all('not_sent'), pg_temp.later('61 minutes') from generate_series(1, 2);
select is(pg_temp.claimed(), 'o:2:0', 'refused twice: tried a third time');
select pg_temp.mark_all('not_sent');
select pg_temp.later('61 minutes');
select is(pg_temp.claimed(), '', 'refused three times in a day: left alone');
select pg_temp.later('22 hours');
select is(pg_temp.claimed(), 'o:2:0', 'and tried again when the first refusal is a day old');
select pg_temp.forget();

-- The cap
insert into public.memberships (org_id, user_id, role) values (pg_temp.org(1), pg_temp.u('p'), 'approver'), (pg_temp.org(1), pg_temp.u('q'), 'approver'), (pg_temp.org(1), pg_temp.u('a'), 'admin');
select pg_temp.task(7, 2, 'z', 25);
select is((select count(*)::int from public.wf_claim_reminders(50, 4)), 2, 'one organization gets at most a quarter of the day, the others still get theirs');
select is(pg_temp.claimed(2), '', 'nothing above the cap');
select is((select count(*)::int from public.wf_claim_reminders(1, 200)), 1, 'never more than asked for');

-- Who may see and call
select pg_temp.forget();
select pg_temp.claimed();
select is_empty(
  $$select r || f from unnest(array['anon', 'authenticated']) r, unnest(array['public.wf_claim_reminders(integer, integer)', 'public.wf_mark_reminder(uuid, text)', 'public.reminder_candidates()']) f where has_function_privilege(r, f, 'execute')$$,
  'nobody signed in, or signed out, can call the functions');
select is_empty(
  $$select r || t || p from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['public.reminder_emails', 'public.reminder_tasks']) t, unnest(array['insert', 'update', 'delete', 'truncate']) p where has_table_privilege(r, t, p)$$,
  'nobody writes the tables directly');
select tests.act_as(pg_temp.u('p'));
select results_eq('select distinct user_id, org_id from public.reminder_emails', $$select pg_temp.u('p'), pg_temp.org(1)$$, 'a person sees their own reminders only');
reset role;
select tests.act_as(pg_temp.u('z'));
select results_eq('select distinct user_id, org_id from public.reminder_tasks', $$select pg_temp.u('z'), pg_temp.org(2)$$, 'and another organization''s owner none of them');
reset role;
select throws_ok('select * from public.wf_claim_reminders(0, 200)', 'invalid_batch', 'not an empty batch');
select throws_ok('select * from public.wf_claim_reminders(10, 0)', 'invalid_cap', 'nor no cap');
select throws_ok($$select public.wf_mark_reminder(gen_random_uuid(), 'sent')$$, 'not_found', 'an unknown email');
select throws_ok($$select public.wf_mark_reminder(gen_random_uuid(), 'maybe')$$, 'invalid_result', 'only the two results');

select * from finish();
rollback;
