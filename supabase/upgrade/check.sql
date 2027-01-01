-- Nothing that was there before the new migrations may be gone after them.
do $$
begin
  if (select count(*) from public.organizations where slug like 'upgrade-%') <> 3
     or (select count(*) from public.invoices where file_name like 'invoice-%') <> 4
     or (select count(*) from public.approval_runs) <> 3
     or (select count(*) from public.invoice_extractions) <> 2 then
    raise exception 'data was lost by a migration';
  end if;
end;
$$;
