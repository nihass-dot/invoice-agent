-- Spec 007 T1: what the trusted cleanup job may see and do. No new table.
--   cleanup_candidates      lists stale uploads and orphaned files older than a grace period
--   cleanup_release_upload  deletes one stale pending row, only once its file is gone
-- Both are callable by service_role only (the scheduled job). Files are never deleted here: the job removes them
-- through the Storage API (deleting from storage.objects in SQL would leave the bytes behind).

create function public.cleanup_candidates(older_than interval)
returns table (kind text, org_id uuid, invoice_id uuid, object_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if older_than is null or older_than < interval '0' then
    raise exception 'invalid_grace';
  end if;

  -- Pending uploads that never finished, with their file if it is stored. A finished invoice is never listed.
  return query
    select 'stale_upload'::text, i.org_id, i.id,
           (select o.name from storage.objects o
             where o.bucket_id = 'invoices' and o.name = i.org_id::text || '/' || i.id::text)
      from public.invoices i
     where i.status = 'uploading' and i.created_at < now() - older_than;

  -- Files that no invoice row accounts for: left after a delete, stray, or of a deleted organization.
  return query
    select case
             when public.invoice_path_org(o.name) is not null
                  and not exists (select 1 from public.organizations g where g.id = public.invoice_path_org(o.name))
               then 'org_deleted_file'
             else 'orphan_file'
           end,
           public.invoice_path_org(o.name),
           public.invoice_path_invoice(o.name),
           o.name
      from storage.objects o
     where o.bucket_id = 'invoices'
       and o.created_at < now() - older_than
       and not exists (
         select 1 from public.invoices i
          where i.id = public.invoice_path_invoice(o.name)
            and i.org_id = public.invoice_path_org(o.name));
end;
$$;

create function public.cleanup_release_upload(invoice uuid, older_than interval)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  released integer;
begin
  if older_than is null or older_than < interval '0' then
    raise exception 'invalid_grace';
  end if;

  delete from public.invoices i
   where i.id = invoice
     and i.status = 'uploading'
     and i.created_at < now() - older_than
     and not exists (
       select 1 from storage.objects o
        where o.bucket_id = 'invoices' and o.name = i.org_id::text || '/' || i.id::text);
  get diagnostics released = row_count;
  return released > 0;
end;
$$;

revoke all on function public.cleanup_candidates(interval) from public, anon, authenticated;
revoke all on function public.cleanup_release_upload(uuid, interval) from public, anon, authenticated;
grant execute on function public.cleanup_candidates(interval) to service_role;
grant execute on function public.cleanup_release_upload(uuid, interval) to service_role;
