-- Spec 004 T2 (1 of 2): the statuses an invoice can have once an approval run exists (rule 18).
-- Alone in this file: Postgres cannot use a new enum value in the transaction that adds it.
alter type public.invoice_status add value 'processing';
alter type public.invoice_status add value 'awaiting_approval';
alter type public.invoice_status add value 'approved';
alter type public.invoice_status add value 'rejected';
alter type public.invoice_status add value 'needs_attention';
