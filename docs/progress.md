# Progress

Update at the end of every working session. A new session reads this first.

## Current phase
Spec 001 (organizations and auth) is implemented (T1 to T8). Spec 002 (invoice upload) is implemented (T1 to T7); merged in PR #8 with CI green.

## Done
- [x] 2027-01-02, limits and corrections: the 200 invoices count per calendar month (UTC), storage stays a lifetime limit until
      a retention period is decided; a limit for what is approved automatically in a day (`above_daily_limit`; existing
      organizations start with their limit for one invoice); approvers, admins and owners can correct the values of a waiting
      invoice, beside what was read (spec 004 rule 24)
- [x] 2027-01-02, backup and reminders: an encrypted backup of rows and invoice files with a tested restore (spec 011, `jobs/backup/`,
      CI job `Backup and restore`), and email reminders for approvals that are due soon or overdue (spec 004 rule 25, off until
      `BRIDGE_MAIL_*` is set). Open for the owner: the backup key, the B2 bucket, the Coolify task, a practice restore, the Brevo account
- [x] 2027-01-01, limits and reopening: 2 organizations per person; 900 MB over all organizations; a same vendor,
      number and total goes to a person (`possible_duplicate`); an owner can reopen a rejected invoice with a reason
      (reopening now has a form on the invoice page); the bridge reads 4 at once and can ping an outside monitor
      (`BRIDGE_PING_URL`); CI applies new migrations to a database with data (`supabase/upgrade/`).
      Decided but not built: Turnstile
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

- [x] 001 T5: invitations. `create_invitation` function (atomic: role check, already-member, replace
      pending incl. expired, insert; takes the hash only), `features/invitations`, members page
      (`/[orgSlug]/settings/members`: invite form, one-time link with copy button, pending list, revoke),
      Vitest integration harness (`npm run test:integration`), pgTAP 08. 100 unit, 133 pgTAP,
      16 integration, 18 e2e tests. Invitation links point at `/invite/<token>`.

- [x] 001 T6: accept invitation. `/invite/[token]` (signed-out visitors sign in and return to the link;
      accepting is a POST button, so link scanners cannot consume it), `acceptInvitation` service with friendly
      errors (wrong email names only the domain; an existing member is redirected into the organization),
      `referrer: no-referrer` and `noindex` on the page. pgTAP 09, integration and e2e tests.

- [x] 001 T7: member management and org switcher. `list_members` function (roster with emails for members of
      that org only), `features/members` (change role, remove, leave; the database `last_owner` rule becomes a
      friendly message), roster on the members page, org switcher in the header, "Your organizations" on
      onboarding, pgTAP 10. 129 unit, 148 pgTAP, 34 integration, 27 e2e tests.

- [x] 001 T8: hardening and sign-off. Spec 001 is `implemented`. `11-tenant-table-rules.test.sql` (RLS, policy,
      `org_id`, no anon access for every table, present and future) and `src/test/guardrails.test.ts` (no service-role
      key, `process.env` only in `env.ts`, no logging, layering) turn the review checklist into tests; `/sign-in` no
      longer touches the database client directly. Every acceptance criterion maps to a named test in `tasks.md`.
      135 unit, 153 pgTAP, 34 integration, 27 e2e tests.
      Fixed later (issue #28, see below). Left open on purpose at the time (LOW, from the T7 review): action errors on a database outage are not caught, a role menu
      can show a rejected choice until reload, posting a member's current role is a silent no-op even for plain
      members, member emails are visible to every member (decision recorded in the plan), the roster email type is
      not nullable, a failed leave reports "no permission".

- [x] Spec 002 (invoice upload) reviewed: spec, plan, tasks, ADR 0004 accepted. Decisions: JPEG allowed, 4 MB via
      server action, all members see all invoices, owner/admin can delete before processing.
- [x] 002 T2: file inspection (`src/features/invoices/file.ts`): content type from magic bytes (PDF, PNG, JPEG),
      4 MB limit, SHA-256, display-name cleaning (control and direction-override characters, lone surrogates).
      28 unit tests, mutation-checked.

- [x] 002 T1: database. `invoices` table (RLS, uploaded-only select, unique hash per organization), functions
      `create_invoice`, `finish_invoice_upload`, `abort_invoice_upload`, `delete_invoice`, private bucket `invoices`
      (4 MiB and PDF/PNG/JPEG enforced by the bucket too) with select/insert/delete policies on `storage.objects`.
      Limits: 200 invoices and 200 MiB per organization, 5 pending uploads per member. Review fixes: abort refuses while the file is stored, stale pending rows are released only without a stored file, owners and admins cannot remove a finished invoice's file while its row exists. pgTAP 12 and 13 (257 database assertions in total) and 12 integration tests against the real Storage API (46 integration tests in total).

- [x] 002 T3: upload service, repo and server action (`features/invoices`). Flow: inspect, create pending row, store,
      finish; on any failure remove the file first, then abort. Server-action body limit 4.5 MB. A message for every
      failure. 28 service unit tests, 17 integration tests against the real stack (193 unit and 63 integration
      tests in total), mutation-checked, reviewed (medium findings fixed).

- [x] 002 T4: invoices list and upload page. `list_invoices` and `get_invoice` (uploader emails, 25 per page, pending
      never shown), list with pagination, upload form (browser size check, plain messages), duplicate message with who and
      when, a detail page without Download, header link. 284 database assertions, 213 unit, 67 integration and 35
      browser tests in total. Reviewed; medium findings fixed.

- [x] 002 T5: download. Route handler `GET /[orgSlug]/invoices/[invoiceId]/download` redirects a member to a signed
      link that lives 60 seconds and forces a download; everyone else gets the same 404 (signed out goes to sign-in).
      The signed address is never rendered. The saved name takes its extension from the detected type. Reviewed; high and medium findings fixed. 230 unit, 77 integration and 37 browser tests in total.

- [x] 002 T6: delete. Owner and admin only, with a confirmation step; the row goes first, then the file; a file that
      cannot be removed is reported to the person with its reference. 247 unit, 85 integration and 38 browser tests in total.

- [x] 002 T7: hardening and sign-off. Spec 002 is `implemented` (ADR 0004 accepted). New guardrails: Storage only
      through `features/*/repo.ts`, no public URLs, no bucket changes from app code, no public bucket in any migration
      or config, no-store and no-referrer on the download redirect. pgTAP rules: no public bucket, every bucket has a
      policy that mentions it, no policy for `anon`/`public` on storage objects. Review fix: a file whose invoice is not
      finished is readable only by its uploader (`can_read_invoice_object`; owner/admin also see stale or stray files so
      they can clean them up). Every acceptance criterion maps to a named test in `tasks.md`.
      252 unit, 292 pgTAP, 86 integration and 38 browser tests. Left open on purpose: stale-upload and orphaned-file
      cleanup (operations spec; deleting an organization orphans its files), spec 003 must re-verify stored files.

- [x] 003 T1: database. `invoice_extractions` (RLS, select for members only, no direct writes), functions
      `start_extraction` (limits: 3 counted runs per invoice, 50 per organization per UTC day, 2 in progress per member,
      one per invoice, stale after 5 minutes), `record_extraction`, `fail_extraction`, `list_extractions`. pgTAP 15 (87
      assertions), mutation-checked. Known and accepted: member-recorded results are not trustworthy for automatic
      decisions (spec 004 must use a trusted recorder or a person).

- [x] 003 T2: agent service skeleton (`services/agents`, Python 3, FastAPI). Shared-secret auth and a body-size limit run in
      middleware before the body is parsed; the file is re-checked (hash, type from the first bytes, 4 MiB, 10 PDF pages,
      25 megapixels, unreadable and encrypted files); the answer shape is strict and mirrors the database checks; a fake
      provider is the default; no endpoint docs; 112 pytest tests, mutation-checked, reviewed; new CI job "Agent service (Python)".

- [x] 003 T3: extraction logic (`services/agents`): provider contract returns raw model text; the reply must be exactly one
      JSON object; values cleaned or nulled and flagged; plausibility rules of spec rule 6 (negative amounts, tax above
      total, date range, due before invoice, unknown currency); fixed-word `problems`; prompt `extract_invoice.v1` pinned
      by hash; injection samples never change fields or add calls. 296 pytest tests, mutation-checked, reviewed. CI now
      retries `supabase start` (a slow runner once failed it before any test ran).

- [x] 003 T4: web side of extraction (`src/features/extractions`): start the run row first, download the file as the
      caller, call the agent (one client, the only code that knows its URL and secret), validate the answer with Zod,
      record it; every failure ends the run. Server-only `AGENT_SERVICE_URL` / `AGENT_SERVICE_TOKEN`. Integration tests run
      the real agent with the fake provider. 407 unit and 107 integration tests, mutation-checked, reviewed.

- [x] 003 T5: invoice page panel: "Read this invoice" button, latest reading with confidence and provenance, problems in
      plain words, history newest first; text from the file is only ever shown as text. Playwright starts the real agent
      (fake provider, markers opt-in). 419 unit, 107 integration, 43 browser and 309 agent tests, mutation-checked,
      reviewed.

- [x] 003 T6: evaluation set (20 invented labelled invoices), scoring, recorded-answer replay with a floor enforced in CI,
      generated report, `EXTRACTION_PROVIDER` required, Gemini adapter over plain HTTPS (ADR 0006). The adapter and the
      floor are untested against a real model: the first live run (T6b) needs a key and is still open.

- [x] 003 T7: hardening and sign-off prepared. The review checklist is enforced by guardrails (provider key and address
      only inside the agent, no database or Supabase in the agent, no logging or printing, no tools in the adapter,
      the evaluation floor in CI, and the spec cannot be `implemented` while the floor comes from the fake provider);
      all 12 acceptance criteria are mapped to named passing tests in `tasks.md`. Criteria 2 and 3 are only half shown until
      T6b (the real-model run): the rest of them is proven with the fake provider.

- [x] Low-severity review notes (issues #20, #28, #29), one branch `fix/low-severity-review-notes` with one commit per
      issue; no limit, status or role rule changed. #29 (spec 003 T1): migration `20261225100000_extraction_review_notes.sql`
      (`run_in_progress` names the running run, a delete racing a start is `not_found`, no null or blank problem
      reasons, bidi and zero-width characters stripped from failure details, a stale run ends at `started_at + 5
      minutes`) and pgTAP 16. #28 (spec 001): friendly outage messages in member and organization actions, the role
      menu never keeps a refused choice, posting the current role checks permission first, nullable roster email, leave
      failures say why, email visibility confirmed; pgTAP 17. #20 (spec 002): download redirect on the request origin
      with one auth check, download failures logged through `src/lib/log.ts` (ids and code words only), upload form
      state and accessibility, `formatBytes` boundary, pgTAP 12 and 14 tightened, more never-throws and real-database
      tests. Also fixed a race in the invoice delete browser test (it did not wait for the invitation to be accepted).
      Each issue was code-reviewed before its commit (diff-scoped review, every finding verified; two low findings
      fixed, nothing critical, high or medium). 466 unit, 437 pgTAP, 111 integration and 45 browser tests; lint,
      typecheck, generated types unchanged, build with and without `.env.local`, agent service checks unchanged.

- [x] Spec 007 (operations cleanup, issue #18): a daily trusted job (`jobs/cleanup/`, GitHub Actions `Cleanup`
      workflow) removes stale uploads and orphaned files older than 24 hours: the file first through the Storage API,
      then the row. Dry run unless `CLEANUP_APPLY` is `true`. Service-role key only in the job and its workflow
      (guardrail). Migration `20261225110000_cleanup_functions.sql` (service-role-only functions), pgTAP 18. The
      leftover-file notice now says the file is removed automatically. Skips until the hosted project's secrets exist.
- [x] Spec 008 (request limits, issue #23): per-person and per-organization sliding-window limits for uploads (10 and
      30 a minute) and extraction starts (5 and 20), and 10-minute idempotency keys from the forms, in
      `src/features/limits/` with the `redis` client (ADR 0009). Fails open when Redis is down (database limits still
      apply); `REDIS_URL` optional. CI runs the integration tests with a Redis service.

## In progress
- [ ] Spec 003 (invoice extraction) on branch `feat/003-invoice-extraction`: spec reviewed (all five questions decided
      with the defaults), ADR 0005 accepted, T1 to T7 done; the spec stays open for T6b (the first real evaluation run, needs the owner's provider key), after
      which it is set to `implemented`.

- [x] Spec 004 (approval workflow), `implemented` since T11 below. It began as a draft: `docs/specs/004-approval-workflow/{spec,plan,tasks}.md`
      and ADR 0007 (proposed: outbox plus a small trusted bridge). Status `reviewed`: all eight open questions decided with the
      defaults (2026-12-23). T1 is the Zigflow spike (HTTP call, branch, wait for a signal, timer, compensation,
      Temporal SDK fallback), no product code before it.

- [x] 004 T1: spike in `workflows/spike` (issue #40). Zigflow handles straight sequences but can lose a decision when a wait has
      several deadlines, so `approve-invoice` uses the Temporal TypeScript SDK (ADR 0003, 0007 revised).

- [x] 004 T2 (issue #41): approval settings, runs, tasks, decisions, outbox, simulated ledger and audit log, with the seven
      functions a signed-in person may call. No screen uses them yet and an upload does not start a run yet (T10). No role
      can write these tables directly; the ledger and the audit log are append-only. pgTAP 19 to 21, mutation-checked, and
      two decisions at the same moment were tried with two real sessions.

- [x] 004 T3 (issue #42): the worker's 14 `wf_*` functions and the rules (`rules.v1`), callable by the service role only.
      The rules take no input, and the worker cannot approve, post or end a run against what the database has recorded.
      Nothing calls them yet: the bridge service is next. pgTAP 22 and 23, mutation-checked; two relays claiming at once and
      a decision against an expiry were tried with real sessions.

- [x] 004 T4 (issue #43): `services/bridge/`, the trusted service between database and engine: settings, a wrapper that can
      call only the 14 `wf_*` functions and fetch one invoice file, the outbox relay, the workflow's steps and the agent
      client. No engine yet, so nothing runs in production. Its own CI job; integration tests against the real functions.

- [x] 004 T5 (issue #44): the approval workflow, part 1, in `services/bridge/src/workflows/`: start, read, rules, hold, automatic
      approval, and a person's answer. `npm start` in `services/bridge/` runs relay and worker. Tested with a real Temporal
      server, the real database and the real agent service, in a CI job of its own. It has no deadlines (T6) and no clean-up
      after a failure (T7) yet, so it is not switched on.

- [x] 004 T6 (issue #45): the approval workflow, part 2: a waiting invoice is marked due soon at half its time, overdue and
      escalated at its deadline, and expired after twice that time more, never approved. Another reading can be asked for
      meanwhile without moving the clock.

- [x] 004 T7 (issue #46): the approval workflow, part 3: a step that will never work undoes the run (`needs_attention`, nothing left
      in the ledger). A reconciler finds runs whose workflow is gone: lost by the engine, started again; stopped, ended. Stopping
      the bridge and the engine in the middle of a wait loses, moves and doubles nothing (tested). One new database function:
      a hosted database needs `npx supabase db push`.
- [x] 004 T8 (issue #47): the approval screens. Approval settings (`settings/approvals`), the queue (`approvals`) and the page
      where an approver, admin or owner approves or rejects. A changed invoice, a second decision and an own upload are
      refused in plain words. No new migration. Uploads do not start a run before T10, so the queue stays empty until then
      unless a task is made by hand.
- [x] 004 T9 (issue #48): the timeline and the approval statuses on the invoice pages, in the list and on the dashboard. An
      overdue invoice is highlighted for owners and admins, any member can ask for another reading while a person is waited
      for, and Delete is gone once an approval has started. No new migration. Reopening an invoice that needs attention
      (rule 13) has its database function but no button yet, and no task lists one.
- [x] 004 T10 (issue #49): switched on. An upload starts its approval by itself; "Read this invoice" and the web app's way to
      the agent service are gone, and `AGENT_SERVICE_*` belong to the bridge only. A new invoice cannot be deleted any more
      (rule 18): a wrong upload is rejected. One new migration: a hosted database needs `npx supabase db push`, and there
      the bridge, Temporal and the agent service must run, or invoices stay "Waiting to start".
- [x] 004 T11 (issue #50): signed off. Spec 004 is `implemented`: every acceptance criterion names its tests, and a test checks
      that they exist. CI also replays every workflow it ran. Not covered: approvals still waiting when
      the workflow's code changes (see "Known and accepted" in the spec). New guardrails: no way from the web app to the
      engine, no SQL in the bridge, no shorter deadlines in production.
- [ ] Issue #56 (built; open until somebody has listened with NVDA): every flow works with the keyboard alone and every result is in a place a screen reader reads out (spec 009
      rule 6, `e2e/keyboard.spec.ts`). The list for listening is in `docs/specs/009-ui-refresh/tasks.md`.
- [x] Issue #25: spec 005 (observability) written, status `draft`. Nothing is built.
- [x] Issue #26: spec 006 (deployment) written, with ADR 0013.
- [x] 2027-01-02: spec 006 revised for one server with Coolify and Docker Compose, `reviewed`; ADR 0013 and 0014 accepted. Built: `/healthz`, the bridge's
      heartbeat (T2), the agent's limit per minute (T2), three Dockerfiles, `deploy/`, CI jobs `Images` and `Publish images`. **The containers have
      never been started**: 006 T3, T5 and T6 are open until they have.
- [x] Issue #27: `npm run demo:seed`, the walkthrough `docs/demo.md`, a new `README.md` and `docs/case-study.md`. The demo uses
      the stand-in reader: no real model has been measured (003 T6b, issue #51).

## Next
- [ ] 006 T5 and T6: start the whole stack on a laptop (`node deploy/local.ts up`) and run the full smoke test
- [ ] 006 T7: the same in CI, with the network test, a release and lost engine data (job `Deployment (Compose)`, built 2027-01-02; open until CI has passed)
- [ ] Owner (issue #22): the hosted project exists and is linked. Left: a backup, the 11 waiting migrations, then the sign-in settings in
      `docs/dev-setup.md`, and the three `NEXT_PUBLIC_*` repository variables (without them CI stores no web image)
- [ ] Owner: a server, two domain names, then `docs/release.md`
- [ ] Owner: add `Images (amd64)` and `Images (arm64)` to the required checks (they passed on `main` on 2027-01-02)

## Notes
- Invitation hash is sha256 hex of the raw token, computed in SQL on accept; T5 must hash identically in Node.
- `invitations.token_hash` is not selectable by clients: list columns explicitly.

- Integration tests: `npm run test:integration` (needs `npm run db:start`). `src/test/integration.ts` signs real
  users in through the email-link flow using the local inbox; no service-role key is used anywhere.
- Postman collection for the agent service in `docs/postman/`; `services/agents/tests/test_postman.py` sends its
  requests, so a contract change that forgets it fails CI (issue #59).
- With Cache Components the org guard streams, so a non-member gets the not-found UI with HTTP 200 (not 404).
  No organization data is sent; a missing org and a non-member are indistinguishable.

## Decisions log
- No ORM: `supabase-js` + generated types (ADR 0002)
- A page finds your membership in the one list of your organizations that the menu also uses, so memberships are read
  once per page load (issue #58)
- Magic-link sign-in only; invitations are copy-link, no outbound email in MVP (spec 001)
- Invitation accept requires the signed-in email to match the invited email
- GitHub for hosting and CI
- No email intake in the MVP; uploads only. If added later: a rotatable per-organization forwarding address on an inbound-email service, never mailbox polling (ADR 0008, issue #30)
- Redis for request limits through one `redis` client and `REDIS_URL`; fail open (ADR 0009, spec 008)

## Open questions
- LLM provider for development on free tier

## UI refresh and accessibility (spec 009)
- One palette and shared styles in `globals.css`; landing page and copied free components (spec 010, ADR 0011).
- Fixed from a usability test: menu closing, focus after upload, page titles, skip link, contrast, link size.
- `e2e/navigation.spec.ts` covers the menu, focus after upload, page titles and the current section (issue #57).
- Signed-in pages checked in light and dark at 360 to 1280 px (issue #55): lowest text contrast 5.7 to 1, nothing cut off.
- The invoice list and invoice page show the same reading states as the dashboard, not the stored `uploaded`.
- Technical details are closed by default; one date style and one set of role names; an only owner is told they cannot leave.
- Keyboard and screen reader pass of the remaining flows (issue #56).

## Sign-in and browser protection (2027-01-02)
- The sign-in email carries a code and a link to our own page with a button, so a mail scanner cannot use it up (spec 001).
- Passwords are refused by a Supabase Auth hook; a Content-Security-Policy is set; sign-in has its own limits (spec 008).
- The hosted project needs manual steps for all of this: `docs/dev-setup.md`, "Sign-in settings of the hosted project".

## Audit fixes (2027-01-01, branch `fix/audit-findings`)
- Fixed: invitation limit and sender check, late uploads, runs per day (40), a record of setting and member changes,
  security headers and cookies, sign-in outage screen, download redirect, no second model call when only saving
  failed, dependency scan and time limits in CI.
- Still open from the audit: how long invoices are kept (retention), and the daily use of auto-approve once a real model
  has been measured.
