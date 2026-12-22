-- Spec 002 T1: invoices, their private file bucket, and the functions that are the only way to
-- change them (ADR 0004: row first, then the file, then finish).
--
--   create_invoice          member: checks duplicates and limits, inserts a pending row (status 'uploading')
--   finish_invoice_upload   uploader: confirms the stored file matches, status becomes 'uploaded'
--   abort_invoice_upload    uploader: removes their own pending row after a failure
--   delete_invoice          owner/admin: removes an uploaded invoice
--
-- Clients can only SELECT uploaded invoices. Everything else is a SECURITY DEFINER function that
-- checks the caller itself. Error codes (message text) are stable: not_authenticated, forbidden,
-- invalid_file, duplicate_invoice, invoice_limit, storage_limit, not_found, upload_missing,
-- size_mismatch, type_mismatch, not_deletable.
--
-- Limits (change them here and in spec 002): 4 MiB per file, 200 invoices and 200 MiB per organization.

create type public.invoice_status as enum ('uploading', 'uploaded');

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  -- Kept (as null) if the uploader's account is deleted: the invoice belongs to the organization.
  uploaded_by uuid default auth.uid() references auth.users (id) on delete set null,
  -- Display text only. It is never part of a storage path (the object is named by ids).
  file_name text not null check (char_length(file_name) between 1 and 200),
  content_type text not null check (content_type in ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes integer not null check (size_bytes between 1 and 4194304),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  status public.invoice_status not null default 'uploading',
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  constraint invoices_uploaded_at_matches_status check ((status = 'uploaded') = (uploaded_at is not null))
);

-- One invoice per file content per organization: the database backs up the duplicate check.
create unique index invoices_org_hash_key on public.invoices (org_id, content_sha256);
-- The list page: newest first within an organization.
create index invoices_org_created_idx on public.invoices (org_id, created_at desc, id);

alter table public.invoices enable row level security;

revoke all on public.invoices from anon, authenticated;
grant select on public.invoices to authenticated;

-- Members see finished invoices of their organizations. Pending uploads are invisible to everyone.
create policy invoices_select on public.invoices
  for select to authenticated
  using (status = 'uploaded' and public.is_org_member(org_id));

-- ---------------------------------------------------------------------------------------------
-- create_invoice
-- ---------------------------------------------------------------------------------------------
create function public.create_invoice(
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
      using detail = case when existing.status = 'uploaded' then existing.id::text else '' end;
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

-- ---------------------------------------------------------------------------------------------
-- finish_invoice_upload
-- ---------------------------------------------------------------------------------------------
create function public.finish_invoice_upload(invoice uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.invoices;
  stored jsonb;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into inv from public.invoices i
   where i.id = invoice and i.uploaded_by = uid and i.status = 'uploading'
   for update;
  if not found then
    raise exception 'not_found';
  end if;

  -- Removed from the organization while uploading: the upload fails and nothing is listed.
  if not public.is_org_member(inv.org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select o.metadata into stored from storage.objects o
   where o.bucket_id = 'invoices' and o.name = inv.org_id::text || '/' || inv.id::text;
  if not found then
    raise exception 'upload_missing';
  end if;
  if (stored ->> 'size')::bigint is distinct from inv.size_bytes::bigint then
    raise exception 'size_mismatch';
  end if;
  if (stored ->> 'mimetype') is distinct from inv.content_type then
    raise exception 'type_mismatch';
  end if;

  update public.invoices i set status = 'uploaded', uploaded_at = now() where i.id = inv.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- abort_invoice_upload: quietly does nothing unless the caller owns a pending upload. It refuses while the
-- file is still stored: the row is what accounts for the file's space, so the file goes first.
-- ---------------------------------------------------------------------------------------------
create function public.abort_invoice_upload(invoice uuid)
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

  perform 1 from public.invoices i
   where i.id = invoice and i.uploaded_by = uid and i.status = 'uploading'
   for update;
  if not found then
    return;
  end if;

  if exists (
    select 1 from storage.objects o
     where o.bucket_id = 'invoices' and o.name = (select i.org_id::text || '/' || i.id::text from public.invoices i where i.id = invoice)
  ) then
    raise exception 'delete_file_first';
  end if;

  delete from public.invoices i where i.id = invoice;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- delete_invoice: the app removes the stored file afterwards (never delete from storage.objects in SQL)
-- ---------------------------------------------------------------------------------------------
create function public.delete_invoice(invoice uuid)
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

  -- Later statuses (spec 004) will not be deletable.
  if inv.status <> 'uploaded' then
    raise exception 'not_deletable';
  end if;

  delete from public.invoices i where i.id = inv.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Storage: a private bucket, limited by the bucket itself as well as by the app
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoices', 'invoices', false, 4194304, array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Object names are exactly `<organization id>/<invoice id>`, lowercase uuids. Anything else maps to null
-- (and so to "no access") instead of raising a cast error inside a policy.
create function public.invoice_path_org(object_name text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(object_name, '/', 1)::uuid
  end;
$$;

create function public.invoice_path_invoice(object_name text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(object_name, '/', 2)::uuid
  end;
$$;

-- True when the caller may store this object: a pending invoice of theirs exists at exactly this path.
-- SECURITY DEFINER because pending rows are hidden from the caller by row level security.
create function public.can_upload_invoice_object(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.invoices i
    where i.id = public.invoice_path_invoice(object_name)
      and i.org_id = public.invoice_path_org(object_name)
      and i.status = 'uploading'
      and i.uploaded_by = (select auth.uid())
      and public.is_org_member(i.org_id)
  );
$$;

-- The uploader may remove the file of their own pending upload (cleanup after a failure). Owners and admins
-- may remove a file only once nothing accounts for it any more: its invoice is deleted (delete_invoice first,
-- then the file), or its upload went stale. While a finished invoice exists its file cannot be removed.
create function public.can_delete_invoice_object(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.can_upload_invoice_object(object_name)
      or (
           coalesce(
             public.has_org_role(public.invoice_path_org(object_name), array['owner', 'admin']::public.org_role[]),
             false)
           and not exists (
             select 1 from public.invoices i
              where i.id = public.invoice_path_invoice(object_name)
                and i.org_id = public.invoice_path_org(object_name)
                and not (i.status = 'uploading' and i.created_at < now() - interval '10 minutes'))
         );
$$;

-- Who may see (list, download, sign a link for) a stored file: members of the organization, but only for a FINISHED
-- invoice. A file whose upload is still pending, or that was left behind, is visible only to the people who may
-- remove it (the uploader of their own pending upload; owners and admins once nothing accounts for it any more).
-- This also matters for the Storage API's remove, which reads the rows it deletes.
create function public.can_read_invoice_object(object_name text)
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
             and i.status = 'uploaded')
      );
$$;

create policy invoices_objects_select on storage.objects
  for select to authenticated
  using (bucket_id = 'invoices' and public.can_read_invoice_object(name));

create policy invoices_objects_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'invoices' and public.can_upload_invoice_object(name));

create policy invoices_objects_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'invoices' and public.can_delete_invoice_object(name));
-- No update policy: stored files are never renamed or overwritten.

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
revoke all on function public.create_invoice(uuid, text, text, integer, text) from public, anon;
revoke all on function public.finish_invoice_upload(uuid) from public, anon;
revoke all on function public.abort_invoice_upload(uuid) from public, anon;
revoke all on function public.delete_invoice(uuid) from public, anon;
revoke all on function public.invoice_path_org(text) from public, anon;
revoke all on function public.invoice_path_invoice(text) from public, anon;
revoke all on function public.can_upload_invoice_object(text) from public, anon;
revoke all on function public.can_delete_invoice_object(text) from public, anon;
revoke all on function public.can_read_invoice_object(text) from public, anon;

grant execute on function public.create_invoice(uuid, text, text, integer, text) to authenticated;
grant execute on function public.finish_invoice_upload(uuid) to authenticated;
grant execute on function public.abort_invoice_upload(uuid) to authenticated;
grant execute on function public.delete_invoice(uuid) to authenticated;
grant execute on function public.invoice_path_org(text) to authenticated;
grant execute on function public.invoice_path_invoice(text) to authenticated;
grant execute on function public.can_upload_invoice_object(text) to authenticated;
grant execute on function public.can_delete_invoice_object(text) to authenticated;
grant execute on function public.can_read_invoice_object(text) to authenticated;

comment on table public.invoices is
  'Uploaded invoice files. Changed only through create_invoice, finish_invoice_upload, abort_invoice_upload and delete_invoice.';
