# 007 Operations: cleanup of stale uploads and orphaned files

- Status: implemented (owner decisions 2026-12-25, issue #18); the schedule runs once the hosted project exists (#22)
- Owner: nihass-dot
- Related ADRs: 0001 (tenancy and RLS), 0004 (invoice file storage)

## Goal
Spec 002 deliberately leaves bounded debris behind: a pending upload whose file was stored but never finished keeps
counting towards its organization's limits, and a file can outlive its invoice (a failed removal after a delete, a
stray object, or an organization deleted in the database, whose rows cascade but whose files stay in Storage). Nobody
can see this debris, but it takes space on the free tier and holds quota. This spec adds one trusted, scheduled job
that removes it safely, and tells owners and admins that a leftover file will be removed automatically.

## User stories
- As an owner or admin, when a deleted invoice's file could not be removed, I am told it will be removed
  automatically, so I do not have to ask anyone.
- As the operator, a daily job removes stale uploads and orphaned files, reports what it did, and never touches a
  finished invoice or its file.

## Rules and behavior
1. **Where it runs.** A Node script in `jobs/cleanup/`, run daily by the scheduled GitHub Actions workflow
   `.github/workflows/cleanup.yml` and by hand (`workflow_dispatch`). It is the only code that holds the Supabase
   service-role key, read from the job's own environment (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`; repository
   secrets in CI). No request path, page, action or browser code uses it.
2. **Grace period.** Only debris older than **24 hours** is removed. The job refuses a grace period under 1 hour
   unless it runs against a local stack (`127.0.0.1` or `localhost`), which the tests use.
3. **Dry run by default.** The job lists what it would remove and changes nothing unless started with `--apply`.
   The scheduled workflow passes `--apply` only when the repository variable `CLEANUP_APPLY` is `true`.
4. **What counts as debris.** Each candidate has one kind:
   - `stale_upload`: an invoice row still `uploading` and created more than the grace period ago (whether or not
     its file is stored).
   - `orphan_file`: an object in the `invoices` bucket, older than the grace period, whose name is not
     `<organization id>/<invoice id>` of any invoice row (a failed removal after a delete, or a stray object,
     including a name that is not two ids).
   - `org_deleted_file`: as `orphan_file`, but the first part of the name is an organization id that no longer exists.
5. **Never removed:** a file whose invoice row is `uploaded`, any row that is `uploaded`, any object outside the
   `invoices` bucket, and anything younger than the grace period.
6. **Order for a stale upload: file first, then the row** (as ADR 0004 requires). The row is released only if its
   file is gone; if the file cannot be removed the row stays and keeps counting, and the next run tries again.
7. **Files are removed through the Storage API**, never by deleting from `storage.objects` in SQL (the bytes would
   stay behind).
8. **Database access for the job** is two functions callable only by `service_role` (`anon` and `authenticated`
   cannot execute them): `cleanup_candidates(older_than interval)` lists candidates, and
   `cleanup_release_upload(invoice uuid, older_than interval)` deletes one stale pending row, and only if it is still
   `uploading`, older than the grace period, and has no stored file.
9. **Report.** The job prints one line per candidate (kind, organization id, invoice id or object name, and what it
   did: `would_remove`, `removed`, `kept`, `failed`) and a summary with counts. It never prints keys, signed links
   or file contents. It exits non-zero if any removal failed, so the workflow run shows red.
10. **Owner/admin message.** The notice after a delete whose file could not be removed says the file will be removed
    automatically within a day, and still shows the reference.

## Edge cases
- The same upload is finished between listing and removal: the release function refuses (the row is no longer
  `uploading`), and the file is never removed because its name matches a row.
- Storage lists the file but removing it fails: the row stays, the run reports `failed` and exits non-zero.
- An organization is deleted: its rows cascade, so its files become `org_deleted_file` and are removed after the
  grace period.
- Nothing to clean: the job prints a zero summary and exits 0.
- More than 1,000 candidates: the database API returns at most 1,000 rows per call (`max_rows`), so one run handles
  the first 1,000 and the next runs handle the rest.
- An object name with control characters (only an admin could create one): printed with them replaced by `?`, so it
  cannot fake a report line.
- The key is given only to the two workflow steps that need it, and dependencies are installed with
  `--ignore-scripts`, so no package install script runs with the key in its environment.
- The hosted project or the secrets do not exist yet: the workflow skips with a notice instead of failing.

## Acceptance criteria
1. Given a pending upload older than the grace period with a stored file, when the job runs with `--apply`, then the
   file is removed first, then the row, and the organization's limits are freed.
2. Given a pending upload younger than the grace period, the job keeps it.
3. Given an `uploaded` invoice of any age, its row and file are never candidates.
4. Given a file whose invoice row was deleted, older than the grace period, the job removes it, and no invoice row or
   file of another organization is touched.
5. Given an organization deleted in the database, its files are removed as `org_deleted_file`.
6. Without `--apply` nothing changes.
7. `anon` and `authenticated` cannot execute the cleanup functions; the release function refuses a finished invoice,
   a young pending row and a row whose file is still stored.
8. The service-role key appears only in `jobs/cleanup/` and the cleanup workflow (guardrail).
9. The leftover-file notice says the file will be removed automatically and still shows the reference.

## Out of scope
- Cleanup from a user request path or from browser code.
- Deleting organizations (no feature does that yet).
- Changing invoices, extraction runs or approval behavior beyond removing debris.
- Alerting beyond the workflow run's status (observability is spec 005).

## Open questions
None. Decided on 2026-12-25: GitHub Actions schedule, 24-hour grace, dry run by default, spec number 007.
