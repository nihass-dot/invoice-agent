# Progress

Update at the end of every working session. A new session reads this first.

## Current phase
Week 1: planning and scaffolding complete. Next: implement spec 001, starting with T1.

## Done
- [x] Repo docs skeleton: constitution, brief, architecture, ADRs, spec template
- [x] Spec 001 (org and auth) finalized: spec, plan, and tasks reviewed
- [x] GitHub scaffolding: PR template, task issue template, CI (docs check + app job)

- [x] 001 T1: Next.js 16 app (TypeScript, App Router, Tailwind), Vitest, Playwright config,
      Supabase CLI + local stack verified, env validation (`src/lib/env.ts`), CI runs lint/typecheck/test/build

- [x] 001 T2: migration `20261221101503_orgs_and_auth.sql` (3 tables, RLS, least-privilege grants,
      role helpers, `create_organization`, `accept_invitation`, last-owner trigger), 7 pgTAP files
      (96+ assertions), generated types in `src/lib/db/database.types.ts`, DB tests added to CI

- [x] 001 T3: magic-link sign-in (`/sign-in`, `/auth/callback`, sign-out), deny-by-default `src/proxy.ts`,
      safe `next` redirects, 64 unit tests, 10 Playwright e2e tests reading the local Mailpit inbox, e2e CI job

- [x] 001 T4: create organization (`/onboarding` form -> `create_organization` RPC -> `/[orgSlug]`),
      `[orgSlug]/layout` membership guard (non-member and unknown org both get the not-found page),
      `features/organizations`, `features/auth/queries.ts` (`getCurrentUser`), 5 e2e tests, per-user cap of 10
      created organizations (migration `20261221114509_organization_limit.sql`, pgTAP file 07; 106 assertions total),
      77 unit tests; e2e now runs against the production build (`next build && next start`)

## In progress
- [ ] None

## Next
- [ ] Protect `main` on GitHub and require CI (Database tests, End-to-end tests)
- [ ] 001 T5: invitations (create, copy link, revoke). Needs the Vitest integration harness (see Notes).
- [ ] Decide when to create/link the hosted Supabase project (see docs/dev-setup.md checklist)

## Notes
- Invitation hash is sha256 hex of the raw token, computed in SQL on accept; T5 must hash identically in Node.
- `invitations.token_hash` is not selectable by clients: list columns explicitly.

- Vitest-against-local-Supabase integration tests do not exist yet. T4 is covered by pgTAP (RPC) and
  Playwright (UI + RLS read-back). T5's role-restriction tests need that harness: plan it first (test users
  must be created without putting the service-role key in `src/`; read it via `getEnv()`-style test config).
- With Cache Components the org guard streams, so a non-member gets the not-found UI with HTTP 200 (not 404).
  No organization data is sent; a missing org and a non-member are indistinguishable.

## Decisions log
- No ORM: `supabase-js` + generated types (ADR 0002)
- Magic-link sign-in only; invitations are copy-link, no outbound email in MVP (spec 001)
- Invitation accept requires the signed-in email to match the invited email
- GitHub for hosting and CI

## Open questions
- LLM provider for development on free tier
- Confirm Zigflow capabilities in a spike before relying on it (ADR 0003)
