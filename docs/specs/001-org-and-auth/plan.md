# 001 Plan

Implements `spec.md`. Status: reviewed.

## Approach
- Supabase Auth email code or link via `@supabase/ssr` (cookie-based sessions for the App Router). See "Sign-in email" below.
- Tenancy in Postgres: three tables, RLS on all of them, and a few `security definer` functions
  so policies never query a table they protect (avoids recursive-policy errors).
- Operations that must be atomic or that cross RLS boundaries are Postgres functions called
  with `supabase.rpc(...)` as the signed-in user: `create_organization`, `accept_invitation`.
- Trade-off: some rules live in SQL (closer to the data, testable with pgTAP) rather than in TypeScript.
  The TypeScript services still validate and authorize first (defense in depth).

## Data (migration `0001_orgs_and_auth.sql`)
Enum `org_role`: `owner | admin | approver | member`.

| Table | Columns | Notes |
|---|---|---|
| `organizations` | `id uuid pk default gen_random_uuid()`, `name text not null`, `slug text unique not null`, `created_by uuid references auth.users`, `created_at timestamptz default now()` | slug generated in `create_organization` |
| `memberships` | `org_id uuid references organizations on delete cascade`, `user_id uuid references auth.users on delete cascade`, `role org_role not null`, `created_at`, primary key `(org_id, user_id)` | index on `user_id` |
| `invitations` | `id uuid pk`, `org_id`, `email text not null` (trigger lowercases and trims), `role org_role not null`, `token_hash text unique not null` (64 hex chars), `invited_by uuid default auth.uid()`, `created_at`, `expires_at` (default now + 7 days), `accepted_at`, `accepted_by`, `revoked_at` | partial unique index on `(org_id, email)` where pending (not accepted, not revoked) |

Slugs: lowercase letters, digits and single hyphens, at most 48 characters. A reserved list
(`reserved_org_slugs()`, e.g. `sign-in`, `invite`, `api`, `onboarding`) is rejected by a check
constraint because `/[orgSlug]` would otherwise shadow real routes. A reserved or colliding slug
gets a random 6-character suffix. A name with no letters or digits falls back to `workspace`.

Helper functions (all `security definer`, `set search_path = ''`, `stable` where possible):
- `is_org_member(org uuid) returns boolean`
- `org_role_of(org uuid) returns org_role` (null if not a member)
- `has_org_role(org uuid, roles org_role[]) returns boolean`

RPC functions (called by the signed-in user):
- `create_organization(name text) returns organizations`: inserts org and owner membership in one transaction, generates the slug.
- `accept_invitation(invitation_token text) returns memberships`: takes the **raw** token and hashes it inside the database (`encode(sha256(convert_to(token, 'UTF8')), 'hex')`), so a stored hash is never a usable credential. It compares the invitation email with the caller's **confirmed** email from `auth.users` (not a JWT claim, which can be stale), then inserts the membership and marks the invitation used. Two failures also carry an error DETAIL (migration `20261221160000_accept_invitation_details.sql`): `invitation_email_mismatch` has the invited address's **domain only**, and `already_member` has the organization's slug so the app can redirect the person into it. Failures raise stable message codes, checked in this order so a stranger holding a link learns nothing about its state: `not_authenticated`, `invitation_not_found`, `invitation_email_mismatch`, `invitation_used`, `invitation_revoked`, `invitation_expired`, `already_member`. The app maps these codes to friendly text.
- `create_organization(org_name text)`: raises `invalid_organization_name` for names outside 2 to 60 characters after trimming.

Trigger `ensure_one_owner` on `memberships` (before update or delete): rejects a change that would leave an organization with no owner.

RLS policies (RLS enabled on all three; no policy means no access):
- `organizations`: select if `is_org_member(id)`; update if `has_org_role(id, {owner,admin})`. No direct insert or delete policy (insert goes through the RPC).
- `memberships`: select if `is_org_member(org_id)`; delete if `has_org_role(org_id, {owner,admin})` and (target is not owner or actor is owner), or the row is the user's own (leave); update (role change) if actor is owner, or actor is admin and both old and new role are below owner. Insert only through `accept_invitation`.
- `invitations`: select, insert, update (revoke) only if `has_org_role(org_id, {owner,admin})`; insert of an `owner` role invitation additionally requires actor is owner. Rows are never exposed to invitees directly; they use the RPC.

Privileges (least privilege, on top of RLS): `anon` has no access to these tables or functions.
`authenticated` gets table `select`, and only these writes: `organizations.name` update;
`memberships.role` update and delete; `invitations` insert of `(org_id, email, role, token_hash)`
and update of `revoked_at`. There is no direct insert on organizations or memberships (RPCs only).
`invitations.token_hash` is not selectable, so always list columns explicitly instead of `select('*')`
on that table (the generated type still lists the column). Clients cannot set `expires_at` or `invited_by`.

Generate types: `npm run db:types` (writes `src/lib/db/database.types.ts`).

## Contracts (Zod, in `src/features/*/schema.ts`)
- `signInSchema`: `{ email: string().email() }` (lowercased and trimmed)
- `signInCodeSchema`: `{ email, code: 6 to 10 digits, spaces dropped }`; `linkTokenSchema`: the link's one-time token
- `createOrgSchema`: `{ name: string().trim().min(2).max(60) }`
- `createInvitationSchema`: `{ orgId: uuid, email: email, role: enum(org_role) }`
- `acceptInvitationSchema`: `{ token: string().min(32) }`
- `changeRoleSchema`, `removeMemberSchema`: `{ orgId, userId, role? }`

Server actions (return `{ ok: true, data } | { ok: false, error }`; never throw to the client):
`requestMagicLink`, `signInWithCode`, `signInWithLink`, `createOrganization`, `createInvitation` (returns the one-time link),
`revokeInvitation`, `acceptInvitation`, `changeMemberRole`, `removeMember`, `leaveOrganization`.

`create_invitation(org, invite_email, invite_role, hash)` (T5, migration `20261221150000_create_invitation.sql`) is the only path the app uses to create invitations. It is `security definer` because the already-member check reads `auth.users`, and it does everything atomically: caller must be owner or admin (only an owner may invite an owner), refuse an email that belongs to a member, revoke any earlier unaccepted invitation for the same org and email (expired ones included), insert. It takes the token **hash**, returns only `inv_id, inv_email, inv_role, inv_expires_at`, and raises stable codes: `not_authenticated`, `forbidden` (also for an unknown org, so it cannot probe), `invalid_email`, `invalid_token_hash`, `already_member`. The direct-insert policy from T2 remains as defense in depth. Revoking is a direct update of `revoked_at` under RLS (an admin cannot revoke an owner invitation).

`list_members(org)` (T7, migration `20261221170000_list_members.sql`) returns `member_id, member_email, member_role, joined_at` for the roster. It is `security definer` only because member emails live in `auth.users`, which clients cannot read. It raises `forbidden` (42501) for a non-member or an unknown org (indistinguishable), and orders owner, admin, approver, member, then email. **Decision:** every member of an organization may see the roster with emails (not only owners and admins); the people are already colleagues in the same tenant, and the roster is how a member knows who to ask. Confirmed when the T7 review notes were fixed (issue #28) and pinned by `17-member-review-notes.test.sql` (member, approver and admin see every email; an outsider sees no roster). `member_email` is null for an account without an email address (for example phone-only); the generated type says `string`, so the repo maps it to `string | null` and the roster shows "Account without an email address" with the start of the account id. Changing a role and removing a member are direct updates and deletes under the existing RLS policies; the app only hides controls the policies would reject. The org switcher lists the signed-in user's own memberships (RLS already limits `memberships` select to rows of organizations the user is in, so it also never lists anyone else's).

Invitation token flow: server generates 32 random bytes, base64url-encodes it as the raw token,
stores `sha256(token)` as lowercase hex in `token_hash` (UTF-8 bytes of the token), and returns
`${APP_URL}/invite/${token}` once. The accept path passes the **raw** token to `accept_invitation`,
which hashes it in SQL. A unit test in T5 must prove Node's hash equals the SQL hash (the SQL side is
pinned to the published SHA-256 test vector in `06-accept-invitation.test.sql`).

## Components touched
Routes (`src/app/`): `(marketing)/page`, `sign-in`, `auth/confirm` (the page behind the email's link), `auth/callback` (exchanges the code of Supabase's own link, validates `next`),
`onboarding` (create org), `invite/[token]`, `[orgSlug]/layout` (membership guard), `[orgSlug]/settings/members`.
Proxy (`src/proxy.ts`; Next 16's name for middleware): refreshes the Supabase session cookies with `getClaims()` and redirects unauthenticated requests to `/sign-in?next=...`. It is deny-by-default (see `features/auth/paths.ts`) and is only a first line of defense: pages and actions still call `getUser()`, and RLS enforces data access. `getClaims()` verifies the token locally, so a session revoked on the server still looks signed in to the proxy until the access token expires; therefore the proxy never redirects *away* from `/sign-in`. The sign-in page asks the auth server with `getUser()` and skips the form only for a live session, which avoids a redirect loop with pages that reject a revoked session. Sign-out revokes all sessions (global scope) and falls back to clearing this browser's cookies if the auth server is unreachable.
Features: `features/auth`, `features/organizations`, `features/members`, `features/invitations`
(each with `actions.ts`, `service.ts`, `repo.ts`, `schema.ts`).
Lib: `lib/supabase/{server,route,proxy}.ts` (a browser client is added when first needed), `lib/env.ts`, `lib/errors.ts`.
Org guard (T4): `[orgSlug]/layout` reads the verified user and the caller's own `memberships` row (joined to the organization by slug, filtered by `user_id`). No row means `notFound()`, for a non-member and a missing organization alike, so the guard does not reveal which organizations exist. Creation can still reveal a taken slug (a collision gets a random suffix, as the spec requires), so `create_organization` caps each user at 10 created organizations (migration `20261221114509_organization_limit.sql`, error `organization_limit_reached`); a per-user rate limit in the action (Redis) is a later layer. The guard streams behind `<Suspense>` (it reads `params` and the session), so Next.js has already sent a 200 status by then: the user sees the not-found page, but the HTTP status is 200 with `noindex`. Pages under `/[orgSlug]` need their own `<Suspense>` for request data because the layout stays mounted across navigations between them.
Cache Components note: this app has `cacheComponents` on, so any page that reads `searchParams` or the session streams that part behind `<Suspense>`, and the server client calls `await io()` before the Supabase client reads the clock.
Local Supabase auth settings (`supabase/config.jsonc`): `site_url` and redirect allow-list use `http://localhost:3000`, and email confirmations stay **on** because `accept_invitation` requires a confirmed email. Hosted projects need the same settings: `docs/dev-setup.md`.
UI: sign-in form, create-org form, members table, invite dialog with copy button, org switcher.

## Sign-in email
- Code and link are one token in Supabase: `token_hash` is the hash of the address and the code, and a `GET` on Supabase's
  own link (`/auth/v1/verify`) uses it up. So a code next to that link would not survive a mail scanner. The templates in
  `supabase/templates/` therefore link to `/auth/confirm?token_hash=...&redirect_to=...`; the page has a form, and its action
  calls `verifyOtp({ token_hash, type: "email" })`. The code goes through `verifyOtp({ email, token, type: "email" })`.
- `redirect_to` is the callback address we gave Supabase. Only its `next` is read, through `safeNextPath`.
- `/auth/callback` stays for a hosted project whose templates were not replaced yet.
- Sources: [email prefetching](https://supabase.com/docs/guides/auth/auth-email-templates), and `verify.go` and `magic_link.go`
  in [supabase/auth v2.199.0](https://github.com/supabase/auth/tree/v2.199.0/internal/api), the version the local stack runs.

## No passwords
- `auth_hooks.refuse_passwords(event)` (migration `20270102060000_no_passwords.sql`) is the
  [Custom Access Token hook](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook), which the free plan
  has. It answers 403 when `authentication_method` is `password` and returns every other event unchanged.
- Why not something else: the Before User Created hook cannot see whether a password was chosen (an email sign-in also
  creates a random one); the Password Verification hook needs a Team plan; a trigger on `auth.users` changes a table that
  belongs to Supabase.
- Since v2.198.0 Supabase itself clears an unconfirmed password when a sign-in email is requested. The case left is a person
  who opens the confirmation email that a stranger's sign-up caused. The hook covers it, and passwords set later.

## Testing
| Layer | Tool | Covers |
|---|---|---|
| Policy / SQL | pgTAP via `supabase test db` | Cross-tenant isolation per table, role rules, last-owner trigger, invitation RPC cases (expired, revoked, used, wrong email) |
| Unit | Vitest | Zod schemas, `next` redirect validation, token generation and hashing, slug helper, role-permission helper |
| Integration | Vitest against local Supabase (`npm run test:integration`, files `*.int.test.ts`) | Real service and repo code as real signed-in users (owner, admin, approver, member, stranger): role rules, replacement, revoke, hash equality with SQL. Users sign in through the real email-link flow via the local inbox, so no admin key is needed |
| End to end | Playwright with local Supabase mail inbox | Sign-in by link and by typed code, create org, invite, accept in a second browser context |

Every acceptance criterion in `spec.md` maps to at least one policy, unit, or e2e test.

| Acceptance criterion (spec.md) | Test | Task |
|---|---|---|
| Unauthenticated visit redirects to sign-in | e2e | T3 |
| Magic link requested from the sign-in page | e2e | T3 |
| Opening the link signs nobody in, its button does on any device | `e2e/auth.spec.ts`; `src/features/auth/service.test.ts`, `email-templates.test.ts` | |
| Typed code signs in, a wrong one is refused | `e2e/auth.spec.ts`; `src/features/auth/service.test.ts` | |
| A password gives no session | `src/features/auth/no-passwords.int.test.ts`; `29-no-passwords.test.sql` | |
| The policy blocks nothing needed and blocks other sites | `e2e/content-security-policy.spec.ts`; `src/lib/content-security-policy.test.ts` | |
| User in org X gets no rows from org Y | `supabase/tests/database/02-tenant-isolation.test.sql` | T2 (done) |
| Creating "Acme" creates org and owner membership | `05-create-organization.test.sql` | T2 (done) |
| Owner invites: pending, 7-day expiry, only hash stored, link shown once | `08-create-invitation.test.sql`, `03-role-rules.test.sql`; `invitations.int.test.ts` (hash equality, no token material, expiry); `e2e/invitations.spec.ts` (link shown once, gone after reload) | T2 / T5 (done) |
| Valid invitation accepted by matching email | `06-accept-invitation.test.sql` | T2 (done) |
| Different email cannot use the link | `06-accept-invitation.test.sql` | T2 (done) |
| Expired, revoked, or used invitation creates no membership | `06-accept-invitation.test.sql` | T2 (done) |
| Member or approver cannot invite, remove, or change roles | `03-role-rules.test.sql`; `members.int.test.ts`; `e2e/members.spec.ts` (no controls shown to a plain member) | T2 / T7 (done) |
| Admin cannot invite an owner or change an owner | `03-role-rules.test.sql`; `members.int.test.ts`; `e2e/members.spec.ts` | T2 / T7 (done) |
| Only owner cannot leave or be demoted | `04-last-owner.test.sql`; `members.int.test.ts`; `e2e/members.spec.ts` (friendly message) | T2 / T7 (done) |
| Roster visible to members of that organization only; switcher lists only your organizations | `10-list-members.test.sql`; `members.int.test.ts`; `e2e/members.spec.ts` | T7 (done) |
| External `next` redirect is ignored | unit | T3 |

Structure checks (RLS enabled, no `anon` access, least-privilege grants, exact policy list) live in
`01-schema-and-privileges.test.sql`; `11-tenant-table-rules.test.sql` applies the same rules to every table in
`public`, including ones added later. `src/test/guardrails.test.ts` enforces the code rules (no service-role key,
`process.env` only in `src/lib/env.ts`, no logging, services free of `next/*`, pages free of the database client).
The full criterion-to-test map, with test names, is in `tasks.md` under T8. Test helpers are in `00000-test-helpers.sql`.

## Risks and rollback
- **The hook is on but its function is missing:** then nobody can sign in. Apply the migration before switching the hook on,
  and switch the hook off before removing the function.
- **Magic-link email limits:** Supabase's default hosted mailer is rate limited and meant for testing.
  Local dev uses the built-in test inbox. Verify the current limits before inviting real users, and plan custom SMTP later.
- **Recursive RLS policies:** avoided by routing membership checks through `security definer` helpers.
- **Open redirect in callback:** `next` validated as a relative path in a unit-tested helper.
- **Token exposure:** only hashes stored; the raw link is shown once; never log it. Web-server access logs still record the `/invite/<token>` path, so keep their retention short in operations; the token alone is useless without the invited email's sign-in.
- **Account deletion is blocked for a sole owner:** deleting an `auth.users` row cascades to `memberships`, and the last-owner trigger rejects it (`last_owner`). This is pinned by a test. Account deletion is out of scope for spec 001; when added, transfer ownership or delete the organization first.
- **Expired invitations still count as pending:** the partial unique index cannot use `now()`, so an expired but never revoked invitation would block a new one. `create_invitation` revokes every unaccepted invitation for that org and email in the same transaction (tested in pgTAP 08); an admin cannot replace a pending owner invitation (the function applies the revoke rule itself because it bypasses RLS).
- **Rollback:** migration is additive and isolated; revert by a down migration that drops the three tables, functions, and enum.
