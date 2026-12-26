# 007 Tasks

One task per working session. Each task is small, ordered, and ends with passing tests.

- [x] **T1: Database functions**
  - Migration with `cleanup_candidates` and `cleanup_release_upload`, service-role only; regenerate types.
  - Done when: pgTAP `18-cleanup.test.sql` covers privileges, each kind, the grace boundary, the `uploaded`
    exclusion and the release refusals.
- [x] **T2: The job**
  - `jobs/cleanup/` planner, repo, env and CLI; dry run by default; report and exit code.
  - Done when: unit tests cover ordering, dry run, failures, the grace floor and the report; integration tests cover
    a stale upload with a stored file, an orphan file, a deleted organization's file, and another organization's
    data surviving.
- [x] **T3: Schedule, guardrails, message, docs**
  - `.github/workflows/cleanup.yml` (daily and by hand, skips without secrets, `--apply` only with
    `CLEANUP_APPLY=true`), guardrail for the key, the leftover-file notice wording, dev-setup and progress notes.
  - Done when: lint, typecheck, unit, pgTAP, integration, browser tests and the build pass; every acceptance
    criterion maps to a named test below.

All three tasks were delivered on one branch (`feat/007-operations-cleanup`, issue #18) with a code review before the
commit. Review findings fixed: the workflow first gave the key to the whole job, so `npm ci` install scripts could read
it (high; now only two steps get it and dependencies install with `--ignore-scripts`, with a guardrail); report lines
could be forged by an object name with a newline (low); one run handles at most 1,000 candidates (low; documented).

| # | Acceptance criterion | Named tests |
|---|---|---|
| 1 | A stale upload with a stored file: file removed, then the row, limits freed | `jobs/cleanup/cleanup.int.test.ts` "removes a stale upload's stored file, then its row, and frees the organization's limits"; `core.test.ts` "removes a stale upload's file before releasing its row" |
| 2 | A young pending upload is kept | `18-cleanup.test.sql` "an upload and an orphan younger than the grace period are kept"; `cleanup.int.test.ts` "keeps young debris with the default 24-hour grace period" |
| 3 | An `uploaded` invoice is never a candidate | `18-cleanup.test.sql` "a finished invoice and its file are never candidates, whatever the grace period"; `cleanup.int.test.ts` "removes a file that no invoice accounts for, and leaves finished invoices and other organizations alone" |
| 4 | An orphaned file is removed; other organizations untouched | `cleanup.int.test.ts` (as above); `18-cleanup.test.sql` "with a 24-hour grace: ..." |
| 5 | A deleted organization's files are removed | `cleanup.int.test.ts` "removes the files of an organization deleted in the database" |
| 6 | Without `--apply` nothing changes | `core.test.ts` "changes nothing in a dry run, and says what it would remove"; `cleanup.int.test.ts` "changes nothing in a dry run"; guardrail "removes debris on schedule only when CLEANUP_APPLY is true" |
| 7 | Only `service_role` may call the functions; the release refuses finished, young and file-holding rows | `18-cleanup.test.sql` privilege and release assertions |
| 8 | The service-role key appears only in the cleanup job and its workflows | `src/test/guardrails.test.ts` "the cleanup job (spec 007)" |
| 9 | The leftover-file notice says the file is removed automatically | `e2e/invoices.spec.ts` "an owner deletes an invoice after confirming, ..." |

Final run: 487 unit, 457 pgTAP, 116 integration and 45 browser tests; lint, typecheck, generated types unchanged,
build with and without `.env.local`. The schedule itself runs once the hosted project's secrets exist (#22).
