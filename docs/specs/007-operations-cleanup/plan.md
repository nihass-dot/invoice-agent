# 007 Plan

## Approach
The database decides *what* is debris (one read-only function, so the rule is tested in pgTAP next to the storage
rules); the job does the *removal* through the Storage API with the service-role key, then releases stale rows
through a guarded function. The job's logic is a pure planner (`core.ts`) plus thin I/O (`repo.ts`, `run.ts`), so most
of it is unit-tested without Supabase. Key trade-off: a scheduled GitHub Actions run is free and simple, but only
reaches a hosted project; until #22 creates one it runs locally and in tests.

## Data
Migration `20261225110000_cleanup_functions.sql`, no new table:
- `cleanup_candidates(older_than interval) returns table (kind text, org_id uuid, invoice_id uuid, object_name text)`:
  `security definer`, `search_path ''`, stable. Raises `invalid_grace` for a null or negative interval. Lists
  `stale_upload` rows (`invoices.status = 'uploading' and created_at < now() - older_than`, with `object_name` set
  when the object exists), and objects in bucket `invoices` older than `older_than` with no matching invoice row,
  as `org_deleted_file` when the first path segment is not an existing organization id, else `orphan_file`. Names
  are parsed with the same "two lowercase uuids" rule as `can_read_invoice_object`; anything else is `orphan_file`
  with null ids.
- `cleanup_release_upload(invoice uuid, older_than interval) returns boolean`: deletes the row only if it is
  `uploading`, older than `older_than`, and no object `org_id/invoice_id` exists; returns whether it deleted.
- Both: `revoke all ... from public, anon, authenticated; grant execute ... to service_role`.

## Contracts
- CLI: `node jobs/cleanup/run.ts [--apply] [--grace-hours N]` (Node 22 strips TypeScript types; no build step, no new
  dependency). Environment validated with Zod in `jobs/cleanup/env.ts`: `SUPABASE_URL` (URL) and
  `SUPABASE_SERVICE_ROLE_KEY` (non-empty).
- `planCleanup(candidates, { apply })` returns ordered steps: remove files (for `orphan_file`, `org_deleted_file`,
  and `stale_upload` with an object), then release rows for `stale_upload`.
- `runCleanup(repo, { apply, graceHours })` executes the plan through a `CleanupRepo` (`candidates`, `removeFile`,
  `releaseUpload`) and returns a report; never throws.

## Components touched
- New: `jobs/cleanup/{core,repo,env,run}.ts`, unit and integration tests, `.github/workflows/cleanup.yml`.
- Config: vitest unit and integration includes gain `jobs/**`; tsconfig `allowImportingTsExtensions` (the job imports
  its own `.ts` files so plain Node can run it).
- `src/app/[orgSlug]/invoices/page.tsx`: the leftover-file notice wording.
- Guardrails: the service-role key and `process.env` are allowed in `jobs/cleanup/` only.
- Docs: this spec, `docs/dev-setup.md` (how to run it), `docs/progress.md`, spec 002 "left open" note.

## Testing
- pgTAP `18-cleanup.test.sql`: privileges (AC 7), each kind, the grace boundary, never an `uploaded` row or its file
  (AC 2, 3), the release function's refusals (AC 7).
- Unit `jobs/cleanup/core.test.ts`: ordering (file before row), dry run changes nothing (AC 6), a failed removal
  keeps the row and fails the run, grace below 1 hour refused for a remote URL, report lines carry no secrets.
- Integration `jobs/cleanup/cleanup.int.test.ts` (local stack, local service key): AC 1, 4, 5, and that another
  organization's invoice and file survive.
- E2E: the leftover notice wording in the existing `e2e/invoices.spec.ts` test (AC 9).
- Guardrail: AC 8.

## Risks and rollback
- A wrong candidate rule could remove a live file: mitigated by the `uploaded` exclusion in SQL, the grace period,
  dry run by default, and tests that prove a finished invoice's file survives. Rollback: set `CLEANUP_APPLY` to
  anything but `true` (or disable the workflow); removed debris was invisible and unused.
- The key leaking: it lives only in repository secrets and the job's process; the job never prints it.
