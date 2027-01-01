-- Invented data for the backup test. `:one`, `:two`, `:three` are the contents of the three invoice files.
begin;
insert into auth.users (id, email, encrypted_password, email_confirmed_at, aud, role, raw_user_meta_data) values
  ('a1100000-0000-0000-0000-000000000001', 'owner-backup@example.com', 'invented-hash', now(), 'authenticated', 'authenticated', '{"note": "tab\tand \\ backslash"}'),
  ('a1100000-0000-0000-0000-000000000002', 'member-backup@example.com', '', now(), 'authenticated', 'authenticated', '{}');
update auth.users set recovery_token = 'invented-code' where id = 'a1100000-0000-0000-0000-000000000001';
insert into auth.identities (id, user_id, provider_id, provider, identity_data)
select gen_random_uuid(), id, id::text, 'email', jsonb_build_object('sub', id, 'email', email) from auth.users where email like '%-backup@example.com';
insert into public.organizations (id, name, slug, created_by) values ('b1100000-0000-0000-0000-000000000001', E'Backup\nTest', 'backup-test', 'a1100000-0000-0000-0000-000000000001');
insert into public.memberships (org_id, user_id, role) values
  ('b1100000-0000-0000-0000-000000000001', 'a1100000-0000-0000-0000-000000000001', 'owner'), ('b1100000-0000-0000-0000-000000000001', 'a1100000-0000-0000-0000-000000000002', 'member');
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
select ('c1100000-0000-0000-0000-00000000000' || n)::uuid, 'b1100000-0000-0000-0000-000000000001', 'a1100000-0000-0000-0000-000000000002',
       'secret-supplier-' || n || '.pdf', 'application/pdf', octet_length(content), encode(sha256(convert_to(content, 'UTF8')), 'hex'), 'uploaded', now()
  from (values (1, :'one'), (2, :'two'), (3, :'three')) files (n, content);
-- A finished invoice whose file is gone: the backup counts it, and the restore goes on without it.
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
values ('c1100000-0000-0000-0000-000000000004', 'b1100000-0000-0000-0000-000000000001', 'a1100000-0000-0000-0000-000000000002',
        'secret-supplier-4.pdf', 'application/pdf', 10, repeat('4', 64), 'uploaded', now());
-- A run, its outbox row and its audit entry: a generated column and an identity column among them.
select public.enqueue_approval_run('c1100000-0000-0000-0000-000000000001');
commit;
