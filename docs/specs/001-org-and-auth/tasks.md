# 001 Tasks

One task per working session. Tick a task only when its tests pass. See `plan.md` for design.

- [x] **T1: Scaffold app and local Supabase**
  - Create the Next.js (TypeScript, App Router) app, install `@supabase/ssr`, `@supabase/supabase-js`, `zod`, Vitest, Playwright; `supabase init`; `src/lib/env.ts` validating env vars; `.env.example`; `lint`, `typecheck`, `test` scripts.
  - Done when: `npm run dev` serves a placeholder page, `supabase start` works, and CI app job (lint, typecheck, test) passes with one trivial test.

- [x] **T2: Tenancy migration, RLS, and policy tests**
  - Migration `0001_orgs_and_auth.sql`: enum, tables, helper functions, `create_organization`, `accept_invitation`, `ensure_one_owner` trigger, RLS policies. pgTAP tests. Generate types.
  - Done when: `supabase db reset` and `supabase test db` pass, covering cross-tenant isolation on all three tables, role rules, last-owner protection, and every invitation RPC outcome.

- [x] **T3: Magic-link sign-in and route protection**
  - Supabase clients (server, route-handler, proxy; the browser client is deferred until a client component needs it), `/sign-in` form with `requestMagicLink`, `/auth/callback` with safe `next` handling, `src/proxy.ts` redirect for unauthenticated users (Next 16 renamed middleware to proxy), plus a minimal sign-out and a placeholder `/onboarding` page so sign-in has somewhere to land.
  - Done when: unit tests for `next` validation and schema pass; e2e test signs in through the local test inbox; unauthenticated visit to `/acme/invoices` redirects to sign-in.

- [x] **T4: Create organization and onboarding**
  - `/onboarding` form, `createOrganization` action calling the RPC, redirect to `/[orgSlug]`, `[orgSlug]/layout` membership guard (404 for non-members).
  - Done when: an e2e test creates an org and shows the caller as its owner (role read back through RLS); a non-member sees the not-found page, identical to an unknown org; the slug collision test passes. (The Vitest-against-Supabase integration harness is not built yet, so these are Playwright tests; the RPC itself is covered by `05-create-organization.test.sql`. The harness is a prerequisite of T5.)

- [x] **T5: Invitations (create, copy link, revoke)**
  - Token generation and hashing, `createInvitation` returning the one-time link, members settings page with invite dialog and copy button, pending list with revoke, duplicate-pending replacement (revoke any unaccepted invitation for the same org and email, including expired ones, before inserting), already-a-member message.
  - Delivered as: migration `20261221150000_create_invitation.sql` (atomic `create_invitation` function), `features/invitations`, `/[orgSlug]/settings/members`, the Vitest integration harness (`npm run test:integration`, `src/test/integration.ts`), pgTAP `08-create-invitation.test.sql`.
  - Done when: unit tests for token and hash pass; integration tests cover role restrictions (member/approver rejected, admin cannot invite owner); only the hash is stored (asserted). All met; the integration test also proves Node's sha256 equals the one `accept_invitation` computes in SQL.

- [x] **T6: Accept invitation**
  - `/invite/[token]` landing page (prompts sign-in if needed and preserves the link), `acceptInvitation` action calling the RPC, friendly errors for expired, revoked, used, wrong email.
  - Delivered as: migration `20261221160000_accept_invitation_details.sql` (error DETAIL: invited email domain only, org slug for an existing member), `/invite/[token]` page and `acceptInvitationAction`, `acceptInvitation` service. Accepting is a button press (POST), never a page load, so link scanners cannot use up an invitation.
  - Done when: e2e test has user B accept in a second browser context; mismatched-email, expired, revoked, and reused cases create no membership. Met: e2e covers signed-out sign-in round trip, wrong email, revoked and reused; integration covers wrong email, reused, revoked and unknown; expired is covered in pgTAP 06 (an expired invitation cannot be created through the app).

- [x] **T7: Member management and org switcher**
  - Members table with change role and remove, leave organization, last-owner protection messages, org switcher listing the user's organizations.
  - Delivered as: migration `20261221170000_list_members.sql` (`list_members`, see plan), `features/members` (permissions, service, actions), roster with role menu / remove / leave on `/[orgSlug]/settings/members`, `OrgSwitcher` in the org header, "Your organizations" list on `/onboarding`, pgTAP `10-list-members.test.sql`, `members.int.test.ts`, `e2e/members.spec.ts`.
  - Done when: integration and policy tests cover owner/admin/member permissions and last-owner rules; switcher shows only the user's organizations. Met: integration covers role change/remove/leave per role and the last-owner rules (including the friendly message); e2e covers an owner promoting then removing a member (who then loses access), a member leaving, the sole owner being refused, an admin having no controls over the owner, and the switcher listing only the user's own organizations.

- [ ] **T8: Hardening and sign-off**
  - Review checklist: every table has RLS and a policy test, no service-role key in request paths, no secrets or tokens in logs, `docs/progress.md` updated, spec status set to `implemented`.
  - Done when: full CI is green and each acceptance criterion in `spec.md` has a named passing test noted in this file.
