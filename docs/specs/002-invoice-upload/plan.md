# 002 Plan

Written for the draft spec. Items marked "(open question N)" follow the spec's open questions and may change.

## Approach
Store each invoice as one **row** in `invoices` (who, what, hash, size, status) plus one **private file** in a
Supabase Storage bucket. The two must never disagree, and a member must not be able to fill storage by calling
the storage API directly, so the row is created **first** and the file second:

1. The server action reads the file, checks its content type from the first bytes, checks size, computes the
   SHA-256 hash.
2. It calls the database function `create_invoice`. That function checks membership, duplicates and the
   organization limits, then inserts a row with status `uploading` and returns the invoice id.
3. The action uploads the file to `{org_id}/{invoice_id}` using the signed-in user's session. The storage
   policy only accepts an upload to a path that has a matching `uploading` row created by the same user.
4. The action calls `finish_invoice_upload`, which confirms the file exists with the expected size and sets the
   status to `uploaded`. Only then does the invoice appear in the list.
5. If step 3 or 4 fails, the action calls `abort_invoice_upload` and removes the file if it got there.

Key trade-off: this is more moving parts than "upload, then insert", but it closes the hole where any member
could upload unlimited files straight to storage, and it makes "no half invoices" a database rule instead of
a hope. See ADR 0004.

## Data
Migration `YYYYMMDDHHMMSS_invoices.sql` (timestamp chosen when written).

`invoice_status` enum: `uploading` (internal, never shown), `uploaded`. Later specs add values with
`alter type ... add value`.

`invoices`:

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid pk default gen_random_uuid()` | also the storage object name |
| `org_id` | `uuid not null references organizations on delete cascade` | indexed |
| `uploaded_by` | `uuid not null default auth.uid() references auth.users` | |
| `file_name` | `text not null` | display only, 1 to 200 chars, cleaned in the app |
| `content_type` | `text not null` | check: `application/pdf`, `image/png`, `image/jpeg` |
| `size_bytes` | `integer not null` | check: greater than 0 |
| `content_sha256` | `text not null` | check: 64 lowercase hex |
| `status` | `invoice_status not null default 'uploading'` | |
| `created_at`, `uploaded_at` | `timestamptz` | `uploaded_at` set by `finish_invoice_upload` |

Indexes: `(org_id, created_at desc, id)` for the list; unique `(org_id, content_sha256)` for duplicates.

RLS (ADR 0001): select if `is_org_member(org_id)` and `status = 'uploaded'`. **No** client insert, update or
delete policy: rows change only through the four functions below, all `security definer` with
`set search_path = ''`, execute granted to `authenticated` only (revoked from `public` and `anon`).

Functions (stable error codes, like spec 001):
- `create_invoice(org, file_name, content_type, size_bytes, content_sha256)` returns `invoice_id`.
  Locks the organization row (serializes uploads per organization, fine at this scale), removes an
  abandoned `uploading` row (older than 10 minutes) with the same hash, then checks in this order:
  `not_authenticated`, `forbidden` (not a member, also for an unknown org), `invalid_file`,
  `duplicate_invoice` (DETAIL: the existing invoice id; only same-organization rows are consulted),
  `invoice_limit` (200), `storage_limit` (200 MB), then inserts.
- `finish_invoice_upload(invoice)`: caller must be the uploader of an `uploading` row; the object must exist in
  `storage.objects` with `metadata->>'size'` equal to `size_bytes`. Codes: `not_found`, `upload_missing`,
  `size_mismatch`.
- `abort_invoice_upload(invoice)`: the uploader deletes their own `uploading` row.
- `delete_invoice(invoice)`: `owner` or `admin`, status `uploaded` only. Codes: `not_found` (also for another
  organization's invoice), `forbidden`, `not_deletable`.

Storage: bucket `invoices`, `public = false`, created in the migration (not only in local config, so hosted
projects get it by migration). Policies on `storage.objects` for that bucket, using the path
`{org_id}/{invoice_id}`:
- select: `is_org_member(org_id from the path)`
- insert: allowed only if a `security definer` helper confirms an `uploading` invoice with that exact id and
  org exists and `uploaded_by = auth.uid()`
- delete: the uploader of a still-`uploading` invoice (cleanup after a failure), or an `owner` or `admin` of
  the organization in the path
- no update policy (files are never overwritten)

Objects left behind by a crash have an `uploading` row older than 1 hour. A cleanup function and its schedule
belong to the operations spec (it needs a trusted backend job, which the constitution allows); until then they
are invisible and bounded, because the insert policy needs a row and rows are capped.

## Contracts
- `features/invoices/file.ts` (pure, built in T2): `inspectInvoiceFile({ bytes, name })` returns `{ ok: true, contentType,
  sizeBytes, sha256, displayName }` or `{ ok: false, reason: "empty" | "too_large" | "unsupported_type" }`. Checks run
  cheapest first (empty, size, type) and only an accepted file is hashed. Signatures: PDF `%PDF-` at byte 0; PNG
  `89 50 4E 47 0D 0A 1A 0A`; JPEG `FF D8 FF`. Also exports `detectContentType`, `sha256Hex`, `cleanDisplayName` and the
  constants `MAX_INVOICE_BYTES` (4 MiB) and `MAX_DISPLAY_NAME_LENGTH` (200). `cleanDisplayName` takes `unknown` because
  it reads form data. No dependency is added (Node's `crypto` and a few byte comparisons are enough).
- `schema.ts` (Zod): `orgSlug`, `invoiceId` (uuid), `page` (integer from 1).
- Server actions (never throw to the client): `uploadInvoiceAction` (state: `error { message }`, `duplicate
  { invoiceId, message }`, or redirect to the new invoice), `deleteInvoiceAction`.
- Download is a route handler, `GET /[orgSlug]/invoices/[invoiceId]/download`: reads `request` first, checks the
  user can see the row (RLS), then redirects to `createSignedUrl(path, 60, { download: fileName })`. A plain link
  works without JavaScript and the signed URL is never rendered into the page.
- `next.config`: raise the server-action body limit to a little above 4 MB (default 1 MB). Confirm the exact
  option in `node_modules/next/dist/docs/` first, as CLAUDE.md requires.

## Components touched
- New `src/features/invoices/` (`schema`, `file`, `service`, `repo`, `queries`, `actions`, `permissions`, tests).
  The service imports nothing from `next/*` and nothing from the database client (the guardrail test enforces it).
- Routes: `/[orgSlug]/invoices` (list and upload form), `/[orgSlug]/invoices/[invoiceId]` (detail), the download
  route above. Each page keeps its own `<Suspense>` (the layout stays mounted).
- Header link "Invoices" in `src/app/[orgSlug]/layout.tsx`.
- Storage client calls live only in the repo.
- Test helpers: extend `src/test/fixtures.ts` with an invoice fixture.

## Testing
| Layer | What it proves |
|---|---|
| Unit | magic-byte detection (valid, renamed, truncated, empty, polyglot-looking headers), size limit boundary (4 MB exactly and one byte over), hash is stable and matches a published SHA-256 vector, name cleaning (path traversal, control characters, length, emoji, HTML kept as plain text) |
| pgTAP (`12-invoices.test.sql`, `13-invoice-storage.test.sql`) | tenant isolation on `invoices`, `uploading` rows hidden, direct insert/update/delete refused, each function's roles and codes, duplicate and limits, concurrent duplicate, storage select/insert/delete policies, `anon` has nothing, no public bucket. The generic `11-tenant-table-rules.test.sql` also covers the new table automatically |
| Integration (real local Supabase) | upload round trip returns the same bytes and hash; wrong type, empty, oversize; duplicate in the same organization versus another organization; limit; failed storage step leaves no listed invoice; removed member cannot upload; signed link works then expires (using a short test expiry) |
| End to end (Playwright) | upload a PDF and see it in the list, upload a renamed text file and see the message, duplicate message with link, download works, owner deletes and a member has no delete button, pagination, HTML file name shown as text |

Acceptance criteria mapping is filled in by T7 (as spec 001 did).

## Risks and rollback
- **Malicious files.** A PDF or image can carry active or exploit content. Mitigations: the type is decided by content,
  the file is never opened or rendered by us in this spec, and downloads are forced attachments from a signed link.
  Virus scanning is out of scope; revisit before any preview or extraction feature (spec 003 reads file content).
- **Free-tier storage and bandwidth.** About 1 GB of file storage on the hosted free plan (confirm current limits
  before deploying). The 200 MB per-organization cap and 4 MB per-file cap keep a handful of tenants safe. A Redis
  upload rate limit is a later layer.
- **Request body limits.** Hosting plans cap request bodies (Vercel's Hobby limit is about 4.5 MB; confirm).
  That is why the draft limit is 4 MB (open question 2).
- **Storage tables are Supabase-owned.** Policies are on `storage.objects`; confirm they behave the same after a
  Supabase CLI upgrade (pgTAP will fail loudly). Never delete from `storage.objects` with SQL: the file would stay.
- **Cleanup debt.** Abandoned `uploading` rows and stray objects need the scheduled cleanup (operations spec).
- **Organization deletion** would leave files behind; organization deletion is out of scope in spec 001.
- **Rollback.** The migration is additive: down by dropping the functions, policies, table, type and bucket (empty
  the bucket first through the Storage API).
