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

- [x] **T8: Hardening and sign-off**
  - Review checklist: every table has RLS and a policy test, no service-role key in request paths, no secrets or tokens in logs, `docs/progress.md` updated, spec status set to `implemented`.
  - Done when: full CI is green and each acceptance criterion in `spec.md` has a named passing test noted in this file.
  - Checklist result (each rule now has an automated check, so it stays true):
    - **Every table has RLS, an `org_id`, a policy and no anon access:** the three tables are listed in `01-schema-and-privileges.test.sql`; the new `11-tenant-table-rules.test.sql` checks the same for *any* table added later (RLS on, at least one policy, `org_id` present except on `organizations` itself, no `anon` privileges, no views). Mutation-checked: a table created without RLS fails 4 of its 5 assertions.
    - **No service-role key, no `process.env` outside `src/lib/env.ts`, no `console.*` in app code, services free of `next/*`, services and schemas free of the database client, pages free of the database client:** `src/test/guardrails.test.ts` (runs in `npm test`). Mutation-checked.
    - **No tokens in logs:** the app has no logging calls at all (guardrail above). Repo error messages contain only the database error text, never the token or link. The raw token exists only in the one-time link, the `accept_invitation` RPC argument and the URL the invitee opens; the invite page sends `referrer: no-referrer` and `noindex`.
    - **One layering fix:** `/sign-in` read the auth user through the database client directly; it now uses `features/auth/queries` like every other page.
    - **Known and accepted:** web-server access logs record the invitation URL path, so anyone with log access can see a raw token until it is used, revoked or expired (7 days). It is harmless without the invited email's sign-in (rule 6), and log retention is an operations concern for a later spec. Six LOW review notes from T7 were left unfixed on purpose (recorded in `docs/progress.md`).
  - Acceptance criteria, each with its named passing test (paths relative to the repo root; pgTAP files are in `supabase/tests/database/`):

| # | Acceptance criterion | Named tests |
|---|---|---|
| 1 | Unauthenticated visit to a private page goes to sign-in | `e2e/auth.spec.ts` "an unauthenticated visit to a private page redirects to sign-in and remembers it"; `e2e/organizations.spec.ts` "an unauthenticated visit to an organization page goes to sign-in" |
| 2 | Sign-in form requests a magic link and says to check email | `e2e/auth.spec.ts` "signing in lands on the page the user asked for, then sign-out locks it again"; `src/features/auth/service.test.ts` "sends the link to the normalized email and returns it" |
| 3 | User in org X gets no rows from org Y, for every tenant table | `02-tenant-isolation.test.sql`; `11-tenant-table-rules.test.sql` (every table has RLS, a policy, `org_id`) |
| 4 | Creating "Acme" creates the organization and an owner membership | `05-create-organization.test.sql`; `e2e/organizations.spec.ts` "a signed-in user creates an organization and becomes its owner" |
| 5 | Owner creates an invitation: pending, 7-day expiry, only the hash stored, link shown once | `08-create-invitation.test.sql`; `invitations.int.test.ts` "returns a one-time link whose token the database accepts (Node and SQL hashes agree)", "expires in 7 days and appears in the pending list without any token material", "stores only the hash: clients cannot read the token_hash column at all"; `e2e/invitations.spec.ts` "an owner creates an invitation, copies the link once, and revokes it" |
| 6 | Matching email accepts: membership with that role, invitation marked used | `06-accept-invitation.test.sql`; `invitations.int.test.ts` "lets the invited person join and tells the app where to go"; `e2e/accept-invitation.spec.ts` "a signed-out invitee signs in, comes back to the link, and joins" |
| 7 | A different email cannot use the link | `06-accept-invitation.test.sql`, `09-accept-invitation-details.test.sql`; `invitations.int.test.ts` "refuses a different signed-in email, names only the domain, and creates no membership"; `e2e/accept-invitation.spec.ts` "a different signed-in email cannot use the link and sees only the domain" |
| 8 | Expired, revoked or used invitation creates no membership | `06-accept-invitation.test.sql` (expired, revoked, used); `invitations.int.test.ts` "refuses a used link and creates nothing twice", "refuses a revoked link", "refuses an unknown or malformed token without revealing anything"; `e2e/accept-invitation.spec.ts` "a revoked invitation cannot be accepted" |
| 9 | Member or approver cannot invite, remove or change roles | `03-role-rules.test.sql`; `invitations.int.test.ts` "rejects members and approvers"; `members.int.test.ts` "never lets approvers or members change a role, in the service or the database", "blocks an admin from removing an owner, and members from removing anyone"; `e2e/members.spec.ts` "a plain member sees the roster but has no management controls, and can leave" |
| 10 | Admin cannot invite an owner or change an owner | `03-role-rules.test.sql`; `invitations.int.test.ts` "lets an admin invite below owner but not an owner", "does not let an admin replace a pending owner invitation, which would revoke it"; `members.int.test.ts` "blocks an admin from granting owner or touching an owner (service)", "blocks the same things in the database when the service is bypassed"; `e2e/members.spec.ts` "an admin can manage members below owner but sees no controls for the owner" |
| 11 | The only owner cannot leave or be demoted | `04-last-owner.test.sql`; `members.int.test.ts` "cannot demote themselves, remove themselves or leave", "lets the last owner leave once someone else is an owner"; `e2e/members.spec.ts` "the only owner cannot leave, and is told why" |
| 12 | An external `next` parameter is ignored | `src/features/auth/next-path.test.ts` "rejects open-redirect attempts"; `e2e/auth.spec.ts` "an external next parameter is ignored after sign-in" |

  - Also covered beyond the criteria: invitation replacement and already-member (`e2e/invitations.spec.ts`, `08-create-invitation.test.sql`), roster privacy and switcher (`10-list-members.test.sql`, `members.int.test.ts` "is closed to people outside the organization", "lists only the caller's own organizations, sorted by name", `e2e/members.spec.ts` "lists only your own organizations and moves between them"), organization cap (`07-organization-limit.test.sql`).
  - Final run before sign-off: 135 unit, 153 pgTAP, 34 integration, 27 e2e tests, lint, typecheck and an environment-less build all pass; CI green on pull request #5.

## Review notes fixed after sign-off (issue #28)

The six low-severity notes left open by the T7 review, fixed without changing the role model:

- **Database outage:** the member services (change role, remove, leave) and organization creation never throw; a repo
  that throws or an unreachable database gives `unavailable`, and the actions say "We couldn't reach the server, so
  nothing was changed" instead of showing an error page (`service.test.ts` in members and organizations; the
  integration test "answers unavailable, not 'no permission', when the database cannot be reached").
- **Refused role choice:** a refused change reloads the roster from the server and rebuilds the role menu from the
  server's role, so it never keeps showing the refused choice (`e2e/members.spec.ts` "a refused role choice does not
  stay selected").
- **Posting the current role:** permission is checked first. Someone who could not change that member's role gets
  `forbidden` (as for any change); someone who could gets a success with nothing written. In the database, the same
  update by a member, an approver, or an admin on an owner changes no row (`17-member-review-notes.test.sql`, unit and
  integration tests).
- **Member email visibility:** the decision stands (every member sees the roster's emails); recorded in `plan.md` and
  tested across roles in `17-member-review-notes.test.sql`.
- **Removed-member email:** `Member.email` is `string | null`, because `list_members` returns null for an account
  without an email address; the roster shows a fallback name.
- **Failed leave:** leaving has its own messages: the only owner is told an organization needs at least one owner,
  someone who already left is told they are no longer a member, a refusal says to reload and try again, and an outage
  says they are still a member and to try again shortly (`leaveOrganization` returns `last_owner`, `not_found`,
  `forbidden` or `unavailable`).
