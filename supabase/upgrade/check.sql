-- Nothing that was there before the new migrations may be gone after them.
do $$
begin
  if (select count(*) from public.organizations where slug like 'upgrade-%') <> 3
     or (select count(*) from public.invoices where file_name like 'invoice-%') <> 5
     or (select count(*) from public.approval_runs) <> 4
     or (select count(*) from public.invoice_extractions) <> 2 then
    raise exception 'data was lost by a migration';
  end if;
  -- What could be approved automatically before still can: a day's limit equal to the one for an invoice.
  if (select auto_approve_daily_max_minor from public.approval_settings where org_id = '91000000-0000-0000-0000-000000000002') is distinct from 50000
     or (select auto_approve_daily_max_minor from public.approval_runs where invoice_id = '92000000-0000-0000-0000-000000000005') is distinct from 50000 then
    raise exception 'an organization with automatic approval lost it';
  end if;
end;
$$;
