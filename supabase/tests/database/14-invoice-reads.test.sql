-- Spec 002 T4: list_invoices and get_invoice. Members cannot read auth.users, so these functions join the
-- uploader's email; they check membership themselves and show only finished (uploaded) invoices.
begin;
select plan(33);

select tests.create_user('d4d4d4d4-0000-0000-0000-000000000001', 'owner@example.com');
select tests.create_user('d4d4d4d4-0000-0000-0000-000000000002', 'member@example.com');
select tests.create_user('d4d4d4d4-0000-0000-0000-000000000003', 'stranger@example.com');
select tests.create_user('d4d4d4d4-0000-0000-0000-000000000004', 'gone@example.com');

insert into public.organizations (id, name, slug, created_by) values
  ('e4e4e4e4-0000-0000-0000-000000000001', 'Org X', 'org-x', 'd4d4d4d4-0000-0000-0000-000000000001'),
  ('e4e4e4e4-0000-0000-0000-000000000002', 'Org Y', 'org-y', 'd4d4d4d4-0000-0000-0000-000000000003');
insert into public.memberships (org_id, user_id, role) values
  ('e4e4e4e4-0000-0000-0000-000000000001', 'd4d4d4d4-0000-0000-0000-000000000001', 'owner'),
  ('e4e4e4e4-0000-0000-0000-000000000001', 'd4d4d4d4-0000-0000-0000-000000000002', 'member'),
  ('e4e4e4e4-0000-0000-0000-000000000001', 'd4d4d4d4-0000-0000-0000-000000000004', 'member'),
  ('e4e4e4e4-0000-0000-0000-000000000002', 'd4d4d4d4-0000-0000-0000-000000000003', 'owner');

-- 30 finished invoices in Org X (one minute apart, so the order is known), one pending, one in Org Y.
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, created_at, uploaded_at)
select ('b4b4b4b4-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid,
       'e4e4e4e4-0000-0000-0000-000000000001',
       case when n = 1 then 'd4d4d4d4-0000-0000-0000-000000000004'::uuid
            when n % 2 = 0 then 'd4d4d4d4-0000-0000-0000-000000000001'::uuid
            else 'd4d4d4d4-0000-0000-0000-000000000002'::uuid end,
       'invoice-' || n || '.pdf', 'application/pdf', 1000 + n, lpad(n::text, 64, '0'), 'uploaded',
       timestamptz '2026-03-01 10:00:00+00' + n * interval '1 minute',
       timestamptz '2026-03-01 10:00:00+00' + n * interval '1 minute'
from generate_series(1, 30) n;
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status) values
  ('b4b4b4b4-0000-0000-0000-0000000000f1', 'e4e4e4e4-0000-0000-0000-000000000001', 'd4d4d4d4-0000-0000-0000-000000000002', 'pending.pdf', 'application/pdf', 5, repeat('f', 64), 'uploading');
insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at) values
  ('b4b4b4b4-0000-0000-0000-0000000000e1', 'e4e4e4e4-0000-0000-0000-000000000002', 'd4d4d4d4-0000-0000-0000-000000000003', 'other-org.pdf', 'application/pdf', 5, repeat('e', 64), 'uploaded', now());

-- Privileges --------------------------------------------------------------------------------
select is(
  (select bool_or(has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.list_invoices(uuid, integer)', 'public.get_invoice(uuid)']) f),
  false, 'anon cannot execute the read functions');
select is(
  (select bool_and(has_function_privilege('authenticated', f, 'execute'))
     from unnest(array['public.list_invoices(uuid, integer)', 'public.get_invoice(uuid)']) f),
  true, 'authenticated can execute the read functions');

-- list_invoices -----------------------------------------------------------------------------
select tests.act_as_anon();
select throws_ok($$select * from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)$$, '42501', null, 'anon is refused');
reset role;

select tests.act_as('d4d4d4d4-0000-0000-0000-000000000002');
select is((select count(*)::int from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)), 25, 'page 1 has 25 invoices');
select is((select array_agg(distinct total_count)::int[] from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)), array[30],
  'every row on page 1 carries the same total of finished invoices (the pending one is not counted)');
select is((select array_agg(distinct total_count)::int[] from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2)), array[30],
  'every row on page 2 carries that total too');
select is((select count(*)::int from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2)), 5, 'page 2 has the remaining 5');
select is((select count(*)::int from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 3)), 0, 'a page past the end is empty');
select is((select file_name from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1) limit 1), 'invoice-30.pdf', 'newest first');
select is(
  (select array_agg(file_name order by file_name) from (
     select file_name from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2)) p),
  array['invoice-1.pdf', 'invoice-2.pdf', 'invoice-3.pdf', 'invoice-4.pdf', 'invoice-5.pdf'], 'the oldest five are on page 2');
select is(
  (select count(distinct invoice_id)::int from (
     select invoice_id from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)
     union all select invoice_id from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2)) all_pages),
  30, 'no invoice is repeated or skipped across pages');
select is((select count(*)::int from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1) where file_name = 'pending.pdf'), 0, 'a pending upload is never listed');
select results_eq(
  $$select uploader_email, status::text, content_type, size_bytes from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1) where file_name = 'invoice-29.pdf'$$,
  $$values ('member@example.com', 'uploaded', 'application/pdf', 1029)$$, 'rows carry the uploader email, status, type and size');
select throws_ok($$select * from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000002', 1)$$, '42501', 'forbidden', 'a member of org X cannot list org Y');
select throws_ok($$select * from public.list_invoices('00000000-0000-0000-0000-000000000000', 1)$$, '42501', 'forbidden', 'an unknown organization looks the same');
select throws_ok($$select * from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 0)$$, 'P0001', 'invalid_page', 'page 0 is refused');
select throws_ok($$select * from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', null)$$, 'P0001', 'invalid_page', 'a null page is refused');
select throws_ok($$select * from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2147483647)$$, 'P0001', 'invalid_page', 'an absurd page is refused instead of overflowing');
reset role;

-- A deleted account leaves the invoice with no uploader email.
delete from auth.users where id = 'd4d4d4d4-0000-0000-0000-000000000004';
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000001');
select is((select uploader_email from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2) where file_name = 'invoice-1.pdf'), null,
  'an invoice whose uploader deleted their account is still listed, without an email');
reset role;

-- A different organization sees only its own.
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000003');
select is((select array_agg(file_name) from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000002', 1)), array['other-org.pdf'], 'org Y sees only its own invoice');
select throws_ok($$select * from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)$$, '42501', 'forbidden', 'and cannot list org X');
reset role;

-- get_invoice -------------------------------------------------------------------------------
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000002');
select results_eq(
  $$select file_name, uploader_email, content_sha256, status::text, org_id from public.get_invoice('b4b4b4b4-0000-0000-0000-000000000002')$$,
  $$values ('invoice-2.pdf', 'owner@example.com', lpad('2', 64, '0'), 'uploaded', 'e4e4e4e4-0000-0000-0000-000000000001'::uuid)$$,
  'a member gets the invoice with the uploader email and hash');
select is((select count(*)::int from public.get_invoice('b4b4b4b4-0000-0000-0000-0000000000f1')), 0, 'a pending upload is not found, even for its own uploader');
select is((select count(*)::int from public.get_invoice('b4b4b4b4-0000-0000-0000-0000000000e1')), 0, 'another organization''s invoice is not found');
select is((select count(*)::int from public.get_invoice('00000000-0000-0000-0000-000000000000')), 0, 'an unknown id is not found, the same way');
reset role;
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000001');
select is((select uploader_email from public.get_invoice('b4b4b4b4-0000-0000-0000-000000000001')), null, 'a deleted uploader shows no email');
reset role;
select tests.act_as_anon();
select throws_ok($$select * from public.get_invoice('b4b4b4b4-0000-0000-0000-000000000002')$$, '42501', null, 'anon is refused');
reset role;

-- The members' own view of the table is unchanged: still no pending rows.
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000002');
select is((select count(*)::int from public.invoices where org_id = 'e4e4e4e4-0000-0000-0000-000000000001'), 30, 'direct reads still show finished invoices only');
reset role;

-- Issue #20: the total is the same for every role, and stays right when an uploader is removed ------------------
reset role;
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000001');
select is((select array_agg(distinct total_count)::int[] from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)), array[30],
  'the owner sees the same total on every row');
reset role;
update public.memberships set role = 'approver'
 where org_id = 'e4e4e4e4-0000-0000-0000-000000000001' and user_id = 'd4d4d4d4-0000-0000-0000-000000000002';
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000002');
select is((select array_agg(distinct total_count)::int[] from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)), array[30],
  'an approver sees the same total on every row');
reset role;
-- The approver uploaded every odd-numbered invoice; removing them from the organization keeps those invoices.
delete from public.memberships
 where org_id = 'e4e4e4e4-0000-0000-0000-000000000001' and user_id = 'd4d4d4d4-0000-0000-0000-000000000002';
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000001');
select is((select array_agg(distinct total_count)::int[] from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2)), array[30],
  'after an uploader is removed, their invoices still count in the total');
select is((select count(*)::int from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 2) where file_name = 'invoice-3.pdf'), 1,
  'and their invoices are still listed');
reset role;
select tests.act_as('d4d4d4d4-0000-0000-0000-000000000002');
select throws_ok($$select * from public.list_invoices('e4e4e4e4-0000-0000-0000-000000000001', 1)$$, '42501', null,
  'the removed member no longer sees the list or its total');
reset role;

select * from finish();
rollback;
