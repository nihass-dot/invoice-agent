# 002 Tasks

One task per working session. Tick a task only when its tests pass. See `plan.md` for design.
Resolve the spec's open questions (status `reviewed`) before starting T1.

- [x] **T1: Table, functions, bucket and policies (database only)**
  - Migration: `invoice_status`, `invoices` with indexes and RLS, `create_invoice`, `finish_invoice_upload`, `abort_invoice_upload`, `delete_invoice`, the `invoices` bucket, storage policies and their helpers. Regenerate types (`npm run db:types`).
  - Delivered as: `supabase/migrations/20261222080000_invoices.sql`, pgTAP `12-invoices.test.sql` (72 assertions) and `13-invoice-storage.test.sql` (32), `src/features/invoices/storage.int.test.ts` (12 tests against the real Storage API: the recorded size and mimetype, bucket-level limits, no overwrite, cleanup order). Review fixes applied: abort refuses while the file is stored (`delete_file_first`), stale pending rows are released only without a stored file, at most 5 pending uploads per member (`too_many_pending`), owners and admins cannot remove a finished invoice's file while its row exists, regenerated `database.types.ts`.
  - Done when: `npm run db:test` passes new files `12-invoices.test.sql` and `13-invoice-storage.test.sql` covering isolation, every role, every error code, duplicates, limits, concurrent duplicates, and storage select/insert/delete; `11-tenant-table-rules.test.sql` still passes with the new table. Met (257 assertions in total). Mutation-checked: a storage insert policy that ignores the pending row, an invoices select policy without the membership check, a storage select policy for every signed-in user, the abort guard, the pending cap, the admin delete rule and the stale-row file check each make tests fail. Concurrent duplicates are not exercised in a single-transaction test; the organization row lock serializes them and the unique index on `(org_id, content_sha256)` is the backstop (tested directly).

- [x] **T2: File inspection (pure code)**
  - `features/invoices/file.ts`: content type from magic bytes, size limits, SHA-256, display-name cleaning. No new dependency.
  - Delivered as: `src/features/invoices/file.ts` and `file.test.ts` (28 tests).
  - Done when: unit tests cover valid PDF, PNG and JPEG, a renamed text file, empty, exactly the limit and one byte over, a published SHA-256 vector, and hostile names (traversal, control characters, very long, emoji, HTML). Met, and mutation-checked: an off-by-one on the size limit, no direction-override stripping, and a PDF signature accepted away from byte 0 each make tests fail.

- [x] **T3: Upload service, repo and action**
  - Service, repo (the only code touching storage), Zod schema, `uploadInvoiceAction`, the body-limit setting in `next.config`, error messages for every code (`duplicate_invoice` without detail means "in progress"; `too_many_pending`, `delete_file_first`, `not_found` on finish after a stale release = "try again"). Failure cleanup order: remove the file first, then `abort_invoice_upload`.
  - Delivered as: `schema.ts`, `service.ts` (28 unit tests with a fake repo, including call order), `repo.ts`, `messages.ts`, `types.ts`, `actions.ts`, `next.config.ts` (`bodySizeLimit: "4.5mb"`), and `invoices.int.test.ts` (17 tests against the real stack). Mutation-checked: aborting before removing the file, dropping the duplicate's id, skipping cleanup, mapping "in progress" wrongly and never aborting each make tests fail. Review (code-reviewer rubric) found no critical or high issues; medium ones fixed: an assertion that the service's own try/catch could swallow, "nothing left behind" checks that could not see invisible pending rows (now proven by uploading the same file again as someone else), the action not guarding every throwing call, and the retry having no pause. Not covered here: `storage_limit` against the real stack (200 MiB of files; the database rule is in pgTAP and the message mapping in unit tests) and the action itself (needs Next; the browser test in T4 uploads through it, including a file near 4 MiB).
  - Done when: integration tests (real local Supabase, users per role) show the byte-for-byte round trip, rejection of wrong type, empty and oversize files, same-organization duplicate versus another organization, limits, a simulated storage failure leaving nothing listed, and a removed member being unable to upload.

- [x] **T4: Invoices list and upload page**
  - `/[orgSlug]/invoices` with the upload form, 25 per page with next and previous, "Invoices" link in the header.
  - A file over the 4.5 MB request limit never reaches the action (Next.js answers 413), so the form must check the size in the browser (friendly message, before sending) and handle a rejected action call. The body limit is global to every server action.
  - Delivered as: migration `20261222120000_list_invoices.sql` (`list_invoices`, `get_invoice`), pgTAP `14-invoice-reads.test.sql` (27 assertions; four deliberate breakages caught), reading side of `service.ts` (`listInvoices`, `getInvoice`), `format.ts`, `limits.ts`, `queries.ts`, `duplicateMessage` (who and when), the list and upload page with its client form, a detail page (fields only: it was needed for the duplicate link to work, so T5 adds Download and the not-found tests for it), the header link, `read.int.test.ts` and `e2e/invoices.spec.ts` (8 browser tests, one of which cuts the connection mid-upload, including a 4 MB upload through the server action, which fails if `bodySizeLimit` is removed). Review (code-reviewer rubric) found no critical or high issues; medium ones fixed: a page past the end showed a total of 0 (now clamps to the last page and redirects; the fake repo now behaves like the database), and a failed upload call showed a misleading message and was untested.
  - Needed a small database function (like `list_members`) that returns invoices with the uploader's email, because `auth.users` is not readable by members; the duplicate message should then say when and by whom (spec rule 4), which T3's `duplicate` result only links to. Add its pgTAP test first.
  - Done when: an e2e test uploads a PDF and finds it listed, sees the message for a renamed text file, sees the duplicate message with a working link, pages through 30 invoices, and a file name containing HTML is shown as text.

- [ ] **T5: Invoice detail and download**
  - The detail page itself exists since T4 (fields, same not-found for other organizations' ids, tested in `e2e/invoices.spec.ts`). T5 adds the Download button and the route handler with a 60-second signed link.
  - Done when: integration tests show a member gets a link, a non-member does not, and an expired link fails; an e2e test downloads the file and its bytes match.

- [ ] **T6: Delete**
  - `delete_invoice` wiring, storage removal, delete button for owner and admin only, confirmation.
  - Done when: integration and e2e tests show owner and admin can delete an `uploaded` invoice (file gone, hash can be uploaded again, limits freed) and member or approver cannot, in the service and in the database.

- [ ] **T7: Hardening and sign-off**
  - Extend the guardrail test (no public bucket, no public URLs, storage calls only in the repo), run the review checklist as in spec 001 T8, map every acceptance criterion to a named test here, update `docs/progress.md`, set the spec status to `implemented`.
  - Done when: full CI is green and each acceptance criterion in `spec.md` has a named passing test noted in this file.
