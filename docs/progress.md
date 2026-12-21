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
      safe `next` redirects, 62 unit tests, 9 Playwright e2e tests reading the local Mailpit inbox, e2e CI job

## In progress
- [ ] None

## Next
- [ ] Protect `main` on GitHub and require CI (Database tests, End-to-end tests)
- [ ] 001 T4: create organization and onboarding
- [ ] Decide when to create/link the hosted Supabase project (see docs/dev-setup.md checklist)

## Notes
- Invitation hash is sha256 hex of the raw token, computed in SQL on accept; T5 must hash identically in Node.
- `invitations.token_hash` is not selectable by clients: list columns explicitly.

## Decisions log
- No ORM: `supabase-js` + generated types (ADR 0002)
- Magic-link sign-in only; invitations are copy-link, no outbound email in MVP (spec 001)
- Invitation accept requires the signed-in email to match the invited email
- GitHub for hosting and CI

## Open questions
- LLM provider for development on free tier
- Confirm Zigflow capabilities in a spike before relying on it (ADR 0003)
