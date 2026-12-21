# ADR 0002: Use supabase-js with generated types, no ORM

- Status: accepted
- Date: 2026-12-21

## Context
An ORM maps tables to code objects and builds SQL for you. The team is new to ORMs and already
knows Supabase. RLS (ADR 0001) depends on queries running as the signed-in user.

## Options considered
1. **Drizzle or Prisma:** strong typing and migrations, but connects as a database role directly.
   Making RLS apply needs extra setup that is easy to get wrong. One more tool to learn.
2. **supabase-js + generated types + SQL migrations:** RLS applies automatically with the user's
   token; types come from `supabase gen types`; schema is plain SQL.

## Decision
Use `supabase-js` with generated TypeScript types. Schema changes are SQL migrations managed by
the Supabase CLI. All DB access lives in `repo.ts` files so the data layer can be swapped later.

## Consequences
- Complex queries are written as SQL views or RPC functions rather than ORM code.
- We regenerate types after every migration.
- If we later adopt an ORM, only repos change (layering rule in the constitution).
