-- Spec 004 T10: a finished upload starts its approval. finish_invoice_upload is as before, plus the last step.
-- Invoices uploaded earlier are left alone: they keep the status `uploaded` and can still be deleted.
create or replace function public.finish_invoice_upload(invoice uuid)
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

  -- The invoice, its run and the work for the relay are saved together or not at all (spec 004 rule 1).
  perform public.enqueue_approval_run(inv.id);
end;
$$;

comment on function public.finish_invoice_upload(uuid) is
  'Confirms that the stored file matches what was announced, and queues the invoice''s approval run in the same transaction.';
