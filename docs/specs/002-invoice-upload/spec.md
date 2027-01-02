# 002 Invoice upload, storage and list

- Status: implemented
- Owner: nihass-dot
- Related ADRs: 0001 (RLS multi-tenancy), 0002 (supabase-js, no ORM), 0004 (invoice file storage, accepted)
- Depends on: spec 001 (organizations, memberships, roles)

## Goal
Members of an organization can upload a supplier invoice (a PDF or an image), see every invoice the
organization has uploaded, and download the original file again. Files are private to the organization.
This spec stores and lists invoices only. Reading the invoice with AI is spec 003, and approving it is
spec 004. Getting the file in safely, once, and visible only to the right people is the foundation both
build on.

## User stories
- As a member, I can upload an invoice file so that it is recorded for my organization.
- As a member, I can see a list of my organization's invoices, newest first, so I can find one.
- As a member, I can open one invoice and download the original file.
- As a member, I am told when the file I chose has already been uploaded, so a bill is not entered twice.
- As an owner or admin, I can delete an invoice that has no approval, so an old wrong upload can be undone. (Since spec 004
  every new upload starts its approval at once: a wrong one is rejected there instead.)

## Rules and behavior
1. **Who can do what.** Any member of the organization, whatever their role, can upload, list, open and
   download invoices of that organization. Only an `owner` or `admin` can delete one. Nobody outside the
   organization can do any of it, and a person who leaves or is removed loses access at once.
2. **Allowed files.** PDF, PNG and JPEG only. The type is decided by the **content of the file** (its
   first bytes), not by the file name or the type the browser reports. A file whose content does not
   match an allowed type is rejected, whatever its name says.
3. **Size.** An empty file is rejected. The maximum size is **4 MB** per file (open question 2, decided).
   The limit is checked on the server, not only in the browser.
4. **Duplicates.** The app computes a SHA-256 hash of the file content. If the same organization has
   already uploaded a file with the same hash, the upload is refused with a message that says when it was
   uploaded and by whom, and links to the existing invoice. Another organization uploading the same file
   is not a duplicate and learns nothing about it.
5. **Organization limits** (to stay inside free tiers): at most **200 invoices per calendar month** (UTC, by
   when the upload started) and **200 MB** of stored files per organization. At the limit the upload is refused with a clear
   message and nothing is stored. The count starts again on the 1st of every month, and the message says so. The 200 MB does
   not: it covers every file the organization keeps, so for now it is a lifetime limit. An organization that reaches it cannot
   upload any more until it is decided how long files are kept (a retention period), and the message says that a new month does
   not free any space.
   All organizations together hold at most **900 MB** (the free plan has 1 GB); past it every upload is refused.
   An upload in progress counts towards both limits, so one member may have at most **5 uploads in progress**
   at a time (a sixth is refused with a message to wait for the current ones to finish, or to ask an owner or admin for help if none is running), and cannot use up the
   organization's quota with unfinished uploads.
6. **File names are untrusted text.** The original name is kept for display (trimmed, at most 200
   characters, with control characters, text-direction overrides and unpaired surrogates removed; a name
   with nothing left becomes "Untitled invoice") and is always shown as plain text. It never becomes part of a
   storage path. Files are stored under a generated id.
7. **Files are private.** The storage bucket is not public. A download uses a signed link that works for
   **60 seconds** and is created on demand for a member who passes the check in rule 1. The link
   forces a download (it is not displayed inside our site). The file is saved under the uploader's name
   with an extension that matches its detected type (`evil.html` that really is a PDF is saved as `evil.pdf`)
   and characters that mean something to a file system or a header removed. A signed link is a bearer
   token: one already issued keeps working until it expires (at most 60 seconds), even if the person was
   removed from the organization or the invoice was deleted in that time. No new link is issued after that.
8. **One upload, one outcome.** An upload either creates a complete invoice (a row and its file) or
   nothing. A failure part-way (network drop, storage error) leaves no invoice in the list. Left-over
   pieces are cleaned up and are never visible to anyone: a file whose invoice is not finished can be read only by
   its uploader (and, once it is stale or has no invoice at all, removed by an owner or admin).
9. **Status.** A finished upload starts its approval in the same step, so a new invoice has the status `processing` (spec
   004 rules 1 and 18; until spec 004 T10 it was `uploaded`). Delete is only allowed while the status is `uploaded`: that is
   an invoice from before T10, which has no approval.
   What people see is where the invoice stands with its readings (spec 010 rule 9), not this stored value.
10. **List.** The list shows file name, size, uploader's email, upload time and status, newest first,
    **25 per page**, with next and previous. It is scoped to the organization in the URL
    (`/[orgSlug]/invoices`).
11. **Detail.** `/[orgSlug]/invoices/[invoiceId]` shows the same fields plus the file type and the hash,
    and a Download button. An id that belongs to another organization, or does not exist, shows the same
    not-found page.
    The list shows the uploader's email even after that person has left the organization (the invoice still
    belongs to the organization, and the duplicate message names who uploaded the first copy); an uploader who
    deleted their account shows as "Former member". A page past the end shows the last page.
12. **Untrusted content.** The file is stored and served back unchanged. This spec never opens, renders or
    parses its content (no preview, no text extraction). Spec 003 will treat extracted text as untrusted.
    The database only knows the type, size and hash that the uploading app declared and checks the stored size
    and type against them; it never reads the bytes. A stored file is therefore **untrusted**: a member who
    calls the API directly can store a file whose content differs from what was declared. Anything that later
    reads a file (spec 003) must inspect and re-verify its content again.
13. **Every table and bucket policy is tested.** The `invoices` table follows ADR 0001: it has `org_id`,
    row level security and a policy test. The storage bucket has its own policies and tests.

## Edge cases
- A file renamed from `.exe` to `.pdf`: rejected by rule 2 with a message that names the allowed types.
- A PDF with a wrong extension, such as `invoice.txt`, that really is a PDF: accepted. The kept name is
  shown as typed.
- A name like `../../etc/passwd`, a 5,000-character name, an emoji name, or one containing HTML: stored as
  display text only, never used as a path, shown escaped.
- Two members upload the same file at the same moment: exactly one invoice is created, the other gets
  the duplicate message.
- A member is removed from the organization while their upload is running: the upload fails and nothing
  is stored.
- The connection drops after the file is stored but before the invoice is recorded: the stray file is
  never visible. Its pending row keeps counting towards the limits until the file is removed (the uploader
  can remove it, or an owner or admin once the upload is more than 10 minutes old; the daily cleanup job of spec 007
  removes the file and then the row after 24 hours).
  A pending upload with no stored file is released automatically after 10 minutes.
- An owner or admin cannot remove the file of a finished invoice while the invoice exists: delete the invoice
  first, then the file.
- A signed download link is copied and used after 60 seconds: it no longer works.
- A deleted invoice's file can no longer be downloaded, and its hash can be uploaded again.
- A user in two organizations opens an invoice id from the other organization under the wrong slug:
  not-found, as for any other organization's data.
- The organization is at its invoice or size limit and an owner deletes one: the next upload works. Only invoices without an
  approval can be deleted (spec 004 rule 18), so at the monthly limit most organizations wait for the 1st.
- **Open:** an organization whose files take up 200 MB stays full. Room returns only with a retention period, which is not
  decided yet.
- A month changes at midnight UTC, not in the person's own time zone.
- Deleting removes the invoice first, then its file. If the file cannot be removed (storage failure) the invoice is
  still deleted and no longer counts or shows; the person who deleted it is told on the list page, with the
  reference (`organization id/invoice id`); the daily cleanup job of spec 007 removes the file within a day.
- Deleting an invoice that is already gone (a second tab) simply returns to the list.

## Acceptance criteria
- Given a member of org X, when they upload a valid PDF, then an invoice with status `processing` appears
  in X's list with the right name, size and uploader, and the file can be downloaded byte for byte.
- Given a member, when they upload a file named `x.pdf` whose content is not a PDF, PNG or JPEG, then it
  is rejected and no invoice or file exists.
- Given a member, when they upload an empty file or one larger than the limit, then it is rejected and
  nothing is stored (checked on the server, with the browser check bypassed).
- Given a file already uploaded to org X, when anyone in X uploads the same content again, then it is
  refused with a link to the first invoice, and only one invoice exists.
- Given org Y uploads the same content as org X, then it succeeds and reveals nothing about X.
- Given org X has 200 invoices from this month, or 200 MB from any month, when a member uploads another file, then it is
  refused and nothing is stored. Given its 200 invoices are from last month, then the upload works.
- Given user A in org X only, when A reads invoice rows or files of org Y (through the data API or the
  storage API), then nothing is returned (policy tests for the table and the bucket).
- Given a user outside org X, when they request a signed download for an invoice of X, then no link is
  issued.
- Given a signed link, when it is used after 60 seconds, then the download fails.
- Given an upload that fails after the file reached storage, then no invoice is listed and the stray file
  is removed or unreachable.
- Given an owner or admin, when they delete an `uploaded` invoice, then its row and file are gone; given
  a plain member or approver, when they try, then it is rejected.
- Given 30 invoices, when a member opens the list, then 25 appear newest first and the next page shows
  the rest.
- Given an invoice id from another organization, when a member opens it under their own slug, then the
  not-found page appears, the same as for an unknown id.
- Given a file name containing HTML, when it is listed, then it is shown as text and nothing runs.

## Out of scope
Reading, extracting or previewing file contents (spec 003); approval, statuses beyond `uploaded` and
audit trail (spec 004 and later); email intake; bulk or drag-and-drop folder upload; renaming or editing
an invoice; virus scanning (noted as a risk in the plan); retention rules and soft delete; a Redis rate
limit on uploads (operations spec); files over the size limit (open question 2, decided).

## Open questions
All four were decided with the recommended default before T1 (**Decisions:** JPEG allowed; server action with a 4 MB
limit; every member sees every invoice; owner and admin can delete an `uploaded` invoice). The reasoning is kept below.
1. **JPEG as well as PDF and PNG?** Recommended: yes. Phone photos of paper invoices are usually JPEG, and
   the product brief's list (PDF, PNG) would turn them away.
2. **How does the file get to storage, and what is the size limit?** Recommended: through a server action
   with a **4 MB** limit. It is the simplest design, the server can check the content and compute the
   hash before anything is stored, and nothing in storage exists without a recorded invoice. The cost: a
   scanned multi-page PDF can be larger than 4 MB. The alternative is the browser uploading straight to
   storage with a signed upload link (limit 10 MB or more), which needs a second step to verify the file
   afterwards. Hosting plans also cap request bodies (check the current limit before deploying), so 4 MB is
   a safe floor. Decide before T3.
3. **Can every member see every invoice?** Recommended: yes, consistent with the member list in spec 001.
   The alternative (people see only their own uploads, approvers see all) can be added later as a
   narrower policy without changing the table.
4. **Is delete allowed at all?** Recommended: yes, owner and admin only, and only before processing, so a
   wrong upload can be fixed. A real accounting product may prefer "void" with a record kept. Revisit in
   spec 004 when approvals exist.
