# ADR 0004: Private bucket, row first, upload through the server

- Status: accepted (spec 002 is implemented)
- Date: 2026-12-22

## Context
Spec 002 stores uploaded invoice files. They are confidential, come from untrusted people, and everything
later (AI extraction, approval) depends on a file and its record always agreeing. We run on Supabase free
tier and small hosting plans that cap request sizes.

## Options considered
1. **Public bucket with hard-to-guess names.** Simple, but anyone who learns a link keeps access forever.
2. **File bytes in a database column.** Atomic with the row, but heavy for Postgres and the free database
   size is small.
3. **Private bucket, upload first, insert the row after.** Simple, but a member can call the storage API
   directly and store unlimited files that have no row, bypassing every limit.
4. **Private bucket, row first (status `uploading`), upload through the server, finish with a check.**
   More steps, but storage is writable only for a row the database already approved.
5. **Browser uploads straight to storage with a signed upload link.** Allows larger files, but the server
   cannot inspect the content before it is stored and needs an extra verification step.

## Decision
Option 4. Bucket `invoices` is private. Object path is `{org_id}/{invoice_id}`, never the file name. The server
action decides the content type from the file bytes and computes the SHA-256 hash before anything is stored.
`create_invoice` (database function) checks membership, duplicates and limits and creates an `uploading` row;
the storage insert policy only accepts a path with such a row from the same user; `finish_invoice_upload`
confirms the object and flips the status. Downloads use a signed link that lives 60 seconds and forces a
download. Option 5 stays available if the size limit proves too small.

## Consequences
- "No half invoices" and "no unlimited storage" are enforced by the database, not by careful app code.
- Abandoned `uploading` rows and stray objects need a scheduled cleanup (operations spec). Deleting an organization
  cascades to its invoice rows but not to its files in storage, so those would be orphaned: the same cleanup must
  cover them.
- A file whose invoice is not finished is readable only by its uploader (and by owner/admin when it is stale or has no
  row), through `can_read_invoice_object`, so a half-finished upload is never visible to other members.
- The 4 MB limit follows from request size caps. Raising it means option 5 or a bigger host plan.
- Storage policies live on a Supabase-owned table and need policy tests (`13-invoice-storage.test.sql`).
- The service-role key is not needed anywhere in the upload or download path.
- The database trusts the declared hash and type (it checks stored size and type only). A stored file is untrusted;
  whatever reads it later (spec 003) must re-verify it.
- Quota accounting stays honest because a pending row cannot be aborted while its file is stored, stale rows are
  released only when no file exists, a member can hold at most 5 pending rows, and owners and admins cannot remove
  the file of a finished invoice while its row exists.
