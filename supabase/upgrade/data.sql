-- Data as production might hold it, put in before a change's new migrations. Write it for the schema on `main`.
begin;

insert into auth.users (id, email, email_confirmed_at, aud, role)
select ('90000000-0000-0000-0000-00000000000' || n)::uuid, 'upgrade-' || n || '@example.com', now(), 'authenticated', 'authenticated'
  from generate_series(1, 3) n;

-- One person with more organizations than a newer limit might allow.
insert into public.organizations (id, name, slug, created_by)
select ('91000000-0000-0000-0000-00000000000' || n)::uuid, 'Upgrade ' || n, 'upgrade-' || n, '90000000-0000-0000-0000-000000000001'
  from generate_series(1, 3) n;
insert into public.memberships (org_id, user_id, role)
select id, '90000000-0000-0000-0000-000000000001', 'owner' from public.organizations where slug like 'upgrade-%';
insert into public.memberships (org_id, user_id, role)
values ('91000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', 'admin'),
       ('91000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000003', 'member');
insert into public.approval_settings (org_id, auto_approve_enabled) values ('91000000-0000-0000-0000-000000000001', false);

-- One that approves automatically, up to 500.00 an invoice.
insert into public.approval_settings (org_id, auto_approve_enabled, auto_approve_max_minor) values ('91000000-0000-0000-0000-000000000002', true, 50000);
-- Once `main` has the limit for a day too, it is not the migration that fills it in.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'approval_settings' and column_name = 'auto_approve_daily_max_minor') then
    execute 'update public.approval_settings set auto_approve_daily_max_minor = auto_approve_max_minor';
  end if;
end;
$$;

insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
select ('92000000-0000-0000-0000-00000000000' || n)::uuid, '91000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000003',
       'invoice-' || n || '.pdf', 'application/pdf', 1000, encode(sha256(convert_to('upgrade' || n, 'UTF8')), 'hex'), 'uploaded', now()
  from generate_series(1, 4) n;

insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
values ('92000000-0000-0000-0000-000000000005', '91000000-0000-0000-0000-000000000002', '90000000-0000-0000-0000-000000000001',
        'invoice-5.pdf', 'application/pdf', 1000, encode(sha256('upgrade5'), 'hex'), 'uploaded', now());

-- 1 stays as uploaded, 2 waits to start, 3 is waiting for a person, 4 was rejected. 5 has a run that the rules have yet to judge.
select public.enqueue_approval_run(('92000000-0000-0000-0000-00000000000' || n)::uuid) from generate_series(2, 4) n;
select public.wf_start_run(id, invoice_id) from public.approval_runs where invoice_id in ('92000000-0000-0000-0000-000000000003', '92000000-0000-0000-0000-000000000004');
insert into public.invoice_extractions (org_id, invoice_id, status, finished_at, vendor_name, invoice_number, total_minor, currency,
    confidence, overall_confidence, problems, model, prompt_version, provider, recorded_by)
select org_id, id, 'succeeded', now(), 'Acme', 'INV-1', 5000, 'USD', '{"total_minor": 0.99, "currency": 0.99}', 0.99, '{}', 'fake', 'v1', 'fake', 'workflow'
  from public.invoices where id in ('92000000-0000-0000-0000-000000000003', '92000000-0000-0000-0000-000000000004');
select public.wf_evaluate_rules(id, invoice_id) from public.approval_runs where status = 'running';
select public.wf_create_task(id, invoice_id) from public.approval_runs where status = 'running';
update public.approval_runs set status = 'completed', finished_at = now(), outcome = 'rejected' where invoice_id = '92000000-0000-0000-0000-000000000004';
update public.approval_tasks set status = 'rejected' where invoice_id = '92000000-0000-0000-0000-000000000004';
update public.invoices set status = 'rejected' where id = '92000000-0000-0000-0000-000000000004';

select public.enqueue_approval_run('92000000-0000-0000-0000-000000000005');
select public.wf_start_run(id, invoice_id) from public.approval_runs where invoice_id = '92000000-0000-0000-0000-000000000005';

insert into public.invitations (org_id, email, role, token_hash, invited_by)
values ('91000000-0000-0000-0000-000000000001', 'invited@example.com', 'member', repeat('a', 64), '90000000-0000-0000-0000-000000000001');

commit;
