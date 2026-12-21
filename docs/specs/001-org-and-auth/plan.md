# 001 Plan

Implements `spec.md`. Status: reviewed.

## Approach
- Supabase Auth magic link via `@supabase/ssr` (cookie-based sessions for the App Router).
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
| `invitations` | `id uuid pk`, `org_id`, `email text not null` (stored lowercase), `role org_role not null`, `token_hash text unique not null`, `invited_by uuid`, `expires_at timestamptz not null`, `accepted_at`, `revoked_at`, `created_at` | partial unique index on `(org_id, email)` where pending (not accepted, not revoked) |

Helper functions (all `security definer`, `set search_path = ''`, `stable` where possible):
- `is_org_member(org uuid) returns boolean`
- `org_role_of(org uuid) returns org_role` (null if not a member)
- `has_org_role(org uuid, roles org_role[]) returns boolean`

RPC functions (called by the signed-in user):
- `create_organization(name text) returns organizations`: inserts org and owner membership in one transaction, generates the slug.
- `accept_invitation(token_hash text) returns memberships`: checks pending, not expired, and `lower(auth.jwt() ->> 'email') = email`; inserts membership; marks accepted. Raises distinct error codes per failure.

Trigger `ensure_one_owner` on `memberships` (before update or delete): rejects a change that would leave an organization with no owner.

RLS policies (RLS enabled on all three; no policy means no access):
- `organizations`: select if `is_org_member(id)`; update if `has_org_role(id, {owner,admin})`. No direct insert or delete policy (insert goes through the RPC).
- `memberships`: select if `is_org_member(org_id)`; delete if `has_org_role(org_id, {owner,admin})` and (target is not owner or actor is owner), or the row is the user's own (leave); update (role change) if actor is owner, or actor is admin and both old and new role are below owner. Insert only through `accept_invitation`.
- `invitations`: select, insert, update (revoke) only if `has_org_role(org_id, {owner,admin})`; insert of an `owner` role invitation additionally requires actor is owner. Rows are never exposed to invitees directly; they use the RPC.

Generate types: `supabase gen types typescript --local > src/lib/db/database.types.ts`.

## Contracts (Zod, in `src/features/*/schema.ts`)
- `signInSchema`: `{ email: string().email() }` (lowercased and trimmed)
- `createOrgSchema`: `{ name: string().trim().min(2).max(60) }`
- `createInvitationSchema`: `{ orgId: uuid, email: email, role: enum(org_role) }`
- `acceptInvitationSchema`: `{ token: string().min(32) }`
- `changeRoleSchema`, `removeMemberSchema`: `{ orgId, userId, role? }`

Server actions (return `{ ok: true, data } | { ok: false, error }`; never throw to the client):
`requestMagicLink`, `createOrganization`, `createInvitation` (returns the one-time link),
`revokeInvitation`, `acceptInvitation`, `changeMemberRole`, `removeMember`, `leaveOrganization`.

Invitation token flow: server generates 32 random bytes, base64url-encodes it as the raw token,
stores `sha256(token)` as `token_hash`, returns `${APP_URL}/invite/${token}` once. The accept
path hashes the incoming token the same way before calling the RPC.

## Components touched
Routes (`src/app/`): `(marketing)/page`, `sign-in`, `auth/callback` (exchanges code, validates `next`),
`onboarding` (create org), `invite/[token]`, `[orgSlug]/layout` (membership guard), `[orgSlug]/settings/members`.
Middleware: refresh the Supabase session cookies; redirect unauthenticated requests to `/sign-in?next=...`.
Features: `features/auth`, `features/organizations`, `features/members`, `features/invitations`
(each with `actions.ts`, `service.ts`, `repo.ts`, `schema.ts`).
Lib: `lib/supabase/{server,browser,middleware}.ts`, `lib/env.ts`, `lib/errors.ts`.
UI: sign-in form, create-org form, members table, invite dialog with copy button, org switcher.

## Testing
| Layer | Tool | Covers |
|---|---|---|
| Policy / SQL | pgTAP via `supabase test db` | Cross-tenant isolation per table, role rules, last-owner trigger, invitation RPC cases (expired, revoked, used, wrong email) |
| Unit | Vitest | Zod schemas, `next` redirect validation, token generation and hashing, slug helper, role-permission helper |
| Integration | Vitest against local Supabase | Server actions end to end for org creation, invite, accept |
| End to end | Playwright with local Supabase mail inbox | Magic-link sign-in, create org, invite, accept in a second browser context |

Every acceptance criterion in `spec.md` maps to at least one policy, unit, or e2e test. The
tasks below name which.

## Risks and rollback
- **Magic-link email limits:** Supabase's default hosted mailer is rate limited and meant for testing.
  Local dev uses the built-in test inbox. Verify the current limits before inviting real users, and plan custom SMTP later.
- **Recursive RLS policies:** avoided by routing membership checks through `security definer` helpers.
- **Open redirect in callback:** `next` validated as a relative path in a unit-tested helper.
- **Token exposure:** only hashes stored; the raw link is shown once; never log it.
- **Rollback:** migration is additive and isolated; revert by a down migration that drops the three tables, functions, and enum.
