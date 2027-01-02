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
5. If step 3 or 4 fails, the action first removes the file (if it got there) and only then calls
   `abort_invoice_upload`. The order matters: the uploader may delete a file only while their pending row exists, so
   after an abort a stray file can only be removed by an owner or admin (pinned by `storage.int.test.ts`).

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
| `uploaded_by` | `uuid default auth.uid() references auth.users on delete set null` | nullable: the invoice belongs to the organization if the account is later deleted |
| `file_name` | `text not null` | display only, 1 to 200 chars, cleaned in the app |
| `content_type` | `text not null` | check: `application/pdf`, `image/png`, `image/jpeg` |
| `size_bytes` | `integer not null` | check: between 1 and 4194304 (the 4 MiB limit, repeated in the table as a backstop) |
| `content_sha256` | `text not null` | check: 64 lowercase hex |
| `status` | `invoice_status not null default 'uploading'` | |
| `created_at`, `uploaded_at` | `timestamptz` | `uploaded_at` set by `finish_invoice_upload`; a check keeps it null exactly while the status is `uploading` |

Indexes: `(org_id, created_at desc, id)` for the list; unique `(org_id, content_sha256)` for duplicates.

RLS (ADR 0001): select if `is_org_member(org_id)` and `status = 'uploaded'`. **No** client insert, update or
delete policy: rows change only through the four functions below, all `security definer` with
`set search_path = ''`, execute granted to `authenticated` only (revoked from `public` and `anon`).

Functions (stable error codes, like spec 001; all `security definer`, `set search_path = ''`, execute for `authenticated` only):
- `create_invoice(org, invoice_file_name, invoice_content_type, invoice_size_bytes, invoice_sha256)` returns
  `(invoice_id, storage_path)`. Locks the organization row (serializes uploads per organization, fine at this scale),
  (`for no key update`) and releases every `uploading` row of the organization that is older than 10 minutes **and has
  no stored file**. A stale row whose file is stored is kept, because deleting it would leave a file that nothing
  accounts for (it counts towards the limits until the file is removed). Then checks in this order:
  `not_authenticated`, `forbidden` (not a member, also for an unknown org), `invalid_file`, `duplicate_invoice`
  (DETAIL: the existing invoice id when it is finished, empty while it is still uploading: the app then says "in
  progress" without a link), `too_many_pending` (the caller already has 5 uploads in progress, so one member cannot
  fill the quota with unfinished rows), `invoice_limit` (200 created in this UTC month, since
  `20270102090000_monthly_limit_cap_corrections.sql`), `storage_limit` (200 MiB over all months, pending uploads count), then
  inserts.
- `finish_invoice_upload(invoice)`: caller must be the uploader of an `uploading` row and still a member
  (`forbidden` if they were removed); the object must exist in `storage.objects` with `metadata->>'size'` equal to
  `size_bytes` and `metadata->>'mimetype'` equal to `content_type`. Codes: `not_found`, `forbidden`, `upload_missing`,
  `size_mismatch`, `type_mismatch`.
- `abort_invoice_upload(invoice)`: the uploader deletes their own `uploading` row; for anyone else, or any other
  status, it quietly does nothing (safe to call after any failure). It raises `delete_file_first` while a file is
  stored for that row, because the row is what accounts for the file's space; the caller removes the file, then aborts.
- `list_invoices(org, page_number)` (T4): one page of 25 finished invoices, newest first (`uploaded_at desc, id desc`),
  each row with the uploader's email (members cannot read `auth.users`, so the function joins it, like `list_members`;
  null if the uploader deleted their account) and `total_count`, the number of finished invoices, repeated on every
  row. Codes: `not_authenticated`, `forbidden` (non-member or unknown organization), `invalid_page` (below 1, null or
  above 10000). Pending uploads are never returned.
- `get_invoice(invoice)` (T4): one finished invoice with the uploader's email and hash, or no row for a pending upload,
  an unknown id or another organization's invoice (all look the same). Used by the detail page and by the duplicate
  message ("already uploaded by x on d").
- `delete_invoice(invoice)`: `owner` or `admin`, status `uploaded` only. Codes: `not_found` (a non-member, an unknown
  id and a pending upload all look the same), `forbidden`, `not_deletable` (for later statuses).

Storage: bucket `invoices`, `public = false`, created in the migration (not only in local config, so hosted
projects get it by migration). The bucket itself also refuses files over 4 MiB and any type other than PDF, PNG and
JPEG, so those limits hold even for a direct call to the storage API. Object names are exactly
`<org id>/<invoice id>` (lowercase uuids). Four small helper functions parse and check the name (a malformed name
maps to "no access" instead of raising a cast error inside a policy). Policies on `storage.objects`, all
`to authenticated`:
- select (`can_read_invoice_object`): a member of the organization in the path, but only for a file whose invoice is
  finished (`uploaded`); a file whose invoice is still `uploading` is readable only by its uploader, and by owners and
  admins when the delete rule below would let them remove it (a stale pending row or a stray file with no row; the
  Storage API reads a row before it removes it). So a half-finished upload is never visible to other members
- insert: allowed only if `can_upload_invoice_object(name)` (security definer) confirms an `uploading` invoice with that
  exact id and org exists, `uploaded_by = auth.uid()`, and the caller is still a member
- delete (`can_delete_invoice_object`): the uploader of their own still-`uploading` invoice (cleanup after a
  failure); or an `owner` or `admin` of the organization in the path, but only when no invoice row exists for the
  path (it was deleted with `delete_invoice`, or a stray file) or the row is an `uploading` one older than 10
  minutes. Nobody can remove the file of a finished invoice while its row exists, so the `not_deletable` rule
  cannot be bypassed through the storage API.
- no update policy (files are never overwritten or renamed)

Supabase blocks plain SQL deletes on its storage tables (a guard trigger that the Storage API bypasses with a session
setting). The pgTAP file sets `storage.allow_delete_query` for its own transaction so the delete policies can be
tested; the app always deletes through the Storage API.

Trust limit: the database checks the stored size and type against what the uploader declared, but it never reads
the bytes, and the hash is the client's claim. A member calling the APIs directly can therefore store a file that
is not what the declared type or hash says. The app inspects bytes before upload (`file.ts`), but a stored file is
untrusted: spec 003 must re-inspect and may re-hash it before reading it.

Objects left behind by a crash have an `uploading` row older than 1 hour. A cleanup function and its schedule
belong to the operations spec (it needs a trusted backend job, which the constitution allows): spec 007 adds it
(a daily job that removes them after 24 hours). Until it runs they are invisible and bounded, because the insert
policy needs a row and rows are capped.

## Contracts
- `features/invoices/file.ts` (pure, built in T2): `inspectInvoiceFile({ bytes, name })` returns `{ ok: true, contentType,
  sizeBytes, sha256, displayName }` or `{ ok: false, reason: "empty" | "too_large" | "unsupported_type" }`. Checks run
  cheapest first (empty, size, type) and only an accepted file is hashed. Signatures: PDF `%PDF-` at byte 0; PNG
  `89 50 4E 47 0D 0A 1A 0A`; JPEG `FF D8 FF`. Also exports `detectContentType`, `sha256Hex`, `cleanDisplayName` and the
  constants `MAX_INVOICE_BYTES` (4 MiB) and `MAX_DISPLAY_NAME_LENGTH` (200). `cleanDisplayName` takes `unknown` because
  it reads form data. No dependency is added (Node's `crypto` and a few byte comparisons are enough).
- `schema.ts` (Zod): `orgSlug`, `invoiceId` (uuid), `page` (integer from 1).
- `service.ts` (built in T3): `uploadInvoice({ orgId, file: { bytes, name } }, { repo })` never throws and returns
  `{ ok: true, invoiceId }` or `{ ok: false, reason }` with reason one of `invalid_input`, `empty`, `too_large`,
  `unsupported_type`, `duplicate` (plus `invoiceId` of the finished first copy), `duplicate_in_progress` (the first
  copy is still uploading: no link), `too_many_pending`, `invoice_limit`, `storage_limit`, `forbidden`, `try_again`
  (finish found the pending row gone), `unavailable`. `InvoiceRepo` (`createPending`, `storeFile`, `finish`,
  `removeFile`, `abort`) is the seam: `repo.ts` is the only code touching Supabase and Storage, tests use a fake.
  After any failure once the row exists: remove the file (one retry after a short pause), then abort; if the file
  cannot be removed the row is left on purpose (it keeps counting, and the database refuses to abort it). Known
  gap until the operations spec: such a row keeps its hash as "in progress" and counts towards the member's 5
  pending uploads; the messages tell the person to ask an owner or admin, who can remove the stale file (storage
  policy) after 10 minutes, but there is no screen for it yet.
- Server actions (never throw to the client): `uploadInvoiceAction` (form fields `orgSlug`, `file`; state: `error
  { message }`, `duplicate { invoiceId | null, message }`, or `done { invoiceId }`; the form in T4 decides where to
  go next), `deleteInvoiceAction` (T6). The organization comes from the slug and the caller's verified membership.
  Messages for every reason live in `messages.ts`.
- Download is a route handler, `GET /[orgSlug]/invoices/[invoiceId]/download`: reads `request` first, checks the
  user can see the row (RLS), then redirects to a signed link made with `createSignedUrl(path, 60)`, to which the repo adds the `download` name itself. A plain link
  works without JavaScript and the signed URL is never rendered into the page. The `download` query parameter is
  added by our repo, not through supabase-js's `download` option, which encodes the name twice (accents and
  non-Latin letters would be saved as literal `%C3%A9`). The saved name comes from `downloadName` in `file.ts`:
  the stem the uploader chose with unsafe characters removed, plus the extension of the DETECTED type.
- `next.config`: `experimental.serverActions.bodySizeLimit` is `"4.5mb"` (default 1 MB; confirmed in
  `node_modules/next/dist/docs/app/api-reference/config/next-config-js/serverActions.md`): room for a 4 MiB file plus
  the form's overhead, under the roughly 4.5 MB request cap of the free hosting tiers. The action also refuses a
  file over 4 MiB before reading it into memory. The real 4 MiB path through the action is exercised by the
  browser test in T4.

## Components touched
- New `src/features/invoices/` (`schema`, `file`, `service`, `repo`, `queries`, `actions`, `permissions`, tests).
  The service imports nothing from `next/*` and nothing from the database client (the guardrail test enforces it).
- Routes: `/[orgSlug]/invoices` (list and upload form, T4), `/[orgSlug]/invoices/[invoiceId]` (detail: fields only in T4,
  the Download button comes with T5), the download route above (T5). The upload form is a client component that checks
  the size in the browser (a body over the request limit is rejected by Next.js before the action runs) and shows a
  plain message if the action call itself fails. Each page keeps its own `<Suspense>` (the layout stays mounted).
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
- **Cleanup debt.** Abandoned `uploading` rows and stray objects are removed by the scheduled cleanup of spec 007.
- **Organization deletion** would leave files behind; organization deletion is out of scope in spec 001, and spec
  007's cleanup removes such files.
- **Rollback.** The migration is additive: down by dropping the functions, policies, table, type and bucket (empty
  the bucket first through the Storage API).
