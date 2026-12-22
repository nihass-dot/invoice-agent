-- Spec 002 T4: list_invoices and get_invoice.
--
-- Members can read `invoices` (finished ones only, by row level security) but not `auth.users`, so they cannot
-- show who uploaded a file. These functions join the two, like `list_members`. They are SECURITY DEFINER because
-- of that join, so they check membership themselves, and they return finished (`uploaded`) invoices only: a
-- pending upload is never listed or found, not even by its own uploader.
--
-- Page size is fixed at 25 (spec rule 10). `total_count` is the number of finished invoices in the organization,
-- repeated on every row, so the page can show "next" without a second query.

create function public.list_invoices(org uuid, page_number integer default 1)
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
     where i.org_id = org and i.status = 'uploaded'
     order by i.uploaded_at desc, i.id desc
     limit 25 offset (page_number - 1) * 25;
end;
$$;

create function public.get_invoice(invoice uuid)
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
     where i.id = invoice and i.status = 'uploaded' and public.is_org_member(i.org_id);
end;
$$;

revoke all on function public.list_invoices(uuid, integer) from public, anon;
revoke all on function public.get_invoice(uuid) from public, anon;
grant execute on function public.list_invoices(uuid, integer) to authenticated;
grant execute on function public.get_invoice(uuid) to authenticated;

comment on function public.list_invoices(uuid, integer) is
  'One page (25) of an organization''s finished invoices with uploader emails, for its members only.';
comment on function public.get_invoice(uuid) is
  'One finished invoice with the uploader email, or nothing, for members of its organization only.';
