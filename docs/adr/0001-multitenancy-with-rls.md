# ADR 0001: Shared-database multi-tenancy with Row Level Security

- Status: accepted
- Date: 2026-12-21

## Context
Approval Desk serves many organizations. Leaking one organization's invoices to another is the
worst failure we can have. We run on Supabase free tier, so one database is the practical choice.

## Options considered
1. **Database per tenant:** strongest isolation, but impractical on free tier and heavy to operate.
2. **Schema per tenant:** better isolation, awkward migrations and tooling.
3. **Shared tables with `org_id` + Postgres RLS:** simple, cheap, well supported by Supabase.

## Decision
Shared tables. Every tenant-owned table has `org_id` and RLS policies that allow access only to
members of that organization. Application code also checks authorization (defense in depth).

## Consequences
- Every migration that adds a table must add policies and a policy test.
- User-facing queries go through `supabase-js` with the user's session so RLS applies.
- The service-role key (bypasses RLS) is restricted to trusted backend jobs.
- Policy helper functions (e.g. `is_org_member(org_id)`) must be fast and indexed.
