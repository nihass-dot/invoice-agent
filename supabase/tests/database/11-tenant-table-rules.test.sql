-- Spec 001 T8: rules that hold for EVERY table in the public schema, so a table added later
-- without row level security, an org_id column, or a policy fails here instead of shipping.
-- (01-schema-and-privileges lists the exact policies of today's tables; this file catches new ones.)
begin;
select plan(5);

select is(
  (select count(*)::int from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity),
  0,
  'every table in public has row level security enabled');

select is(
  (select count(*)::int from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)),
  0,
  'every table in public has at least one policy');

-- organizations is the tenant itself (its id is the org id); every other table needs org_id.
select is(
  (select count(*)::int from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname <> 'organizations'
      and not exists (
        select 1 from pg_attribute a
         where a.attrelid = c.oid and a.attname = 'org_id' and a.attnum > 0 and not a.attisdropped)),
  0,
  'every tenant table other than organizations has an org_id column');

select is(
  (select count(*)::int from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and has_table_privilege('anon', c.oid, 'select, insert, update, delete')),
  0,
  'anon has no access to any table in public');

select is(
  (select count(*)::int from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'v'),
  0,
  'no views in public (a view would run with its owner''s rights and skip row security)');

select * from finish();
rollback;
