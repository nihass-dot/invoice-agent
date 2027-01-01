import { downloadName, inspectInvoiceFile } from "./file";
import type { OrgRole } from "@/features/organizations/service";
import { PAGE_SIZE } from "./limits";
import { canDeleteInvoice } from "./permissions";
import { invoiceIdSchema, orgIdSchema, pageSchema, uploadInputSchema } from "./schema";

export { PAGE_SIZE };

type RepoError = { message?: string } | null;

/** The database's answer to "may this upload start?": a pending row, or a stable error code. */
export type PendingResult =
  | { ok: true; invoiceId: string; path: string }
  | { ok: false; code: string; detail: string | null };

/** What the service needs from the data layer. Implemented in repo.ts, faked in tests. */
export interface InvoiceRepo {
  /** `create_invoice`: checks membership, duplicates and limits and creates a pending (`uploading`) row. */
  createPending(input: {
    orgId: string;
    fileName: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
  }): Promise<PendingResult>;
  /** Stores the bytes at the path the database returned. Storage accepts it only for a pending row. */
  storeFile(path: string, bytes: Uint8Array, contentType: string): Promise<{ error: RepoError }>;
  /** `finish_invoice_upload`: confirms the stored file and makes the invoice visible. */
  finish(invoiceId: string): Promise<{ error: RepoError }>;
  /** Removes a stored file. `removed: false` with no error means there was nothing to remove. */
  removeFile(path: string): Promise<{ removed: boolean; error: RepoError }>;
  /** `abort_invoice_upload`: drops the pending row. The database refuses while the file is still stored. */
  abort(invoiceId: string): Promise<{ error: RepoError }>;
}

export type UploadFailure =
  | "invalid_input"
  | "empty"
  | "too_large"
  | "unsupported_type"
  | "duplicate"
  | "duplicate_in_progress"
  | "too_many_pending"
  | "invoice_limit"
  | "storage_limit"
  | "storage_full"
  | "forbidden"
  | "try_again"
  | "unavailable";

export type UploadResult =
  | { ok: true; invoiceId: string }
  /** `invoiceId` is set only for `duplicate`: the finished invoice that has the same content. */
  | { ok: false; reason: UploadFailure; invoiceId?: string };

/** Database error codes that map straight to a reason. Anything else is "unavailable". */
const CREATE_CODES: Record<string, UploadFailure> = {
  forbidden: "forbidden",
  not_authenticated: "forbidden",
  too_many_pending: "too_many_pending",
  invoice_limit: "invoice_limit",
  storage_limit: "storage_limit",
  storage_full: "storage_full",
};

function createFailure(code: string, detail: string | null): UploadResult {
  if (code === "duplicate_invoice") {
    // The database gives the first invoice's id only when it is finished and so visible to the caller. Anything
    // else (empty, or not a uuid) means the first copy is still uploading: say so, without a link.
    const id = invoiceIdSchema.safeParse(detail);
    return id.success
      ? { ok: false, reason: "duplicate", invoiceId: id.data }
      : { ok: false, reason: "duplicate_in_progress" };
  }
  return { ok: false, reason: CREATE_CODES[code] ?? "unavailable" };
}

type Sleep = (ms: number) => Promise<void>;
const RETRY_DELAY_MS = 400;
const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After a failure: remove the file FIRST, then drop the pending row. The database refuses to drop the row while
 * its file is stored (the row is what accounts for the file's space), so if the file cannot be removed the row
 * stays, keeps counting towards the limits and is cleaned up later. Never throws.
 */
async function cleanUp(repo: InvoiceRepo, invoiceId: string, path: string, sleep: Sleep) {
  try {
    let removal = await repo.removeFile(path);
    if (removal.error) {
      await sleep(RETRY_DELAY_MS); // one retry, after a short pause, for a network blip
      removal = await repo.removeFile(path);
    }
    if (removal.error) return;
    await repo.abort(invoiceId);
  } catch {
    // Nothing more can be done here; the pending row is bounded and invisible.
  }
}

/**
 * Uploads one invoice file for an organization: inspect, create the pending row, store, finish.
 * Either the invoice exists completely or nothing is left visible. Never throws.
 *
 * Who may upload is decided by the database (membership, enforced again by row and storage policies),
 * so the caller only has to be signed in; the action checks that the organization is the caller's.
 */
export async function uploadInvoice(
  input: { orgId: unknown; file: { bytes: Uint8Array; name: unknown } },
  deps: { repo: InvoiceRepo; sleep?: Sleep },
): Promise<UploadResult> {
  const parsed = uploadInputSchema.safeParse({ orgId: input.orgId });
  if (!parsed.success) return { ok: false, reason: "invalid_input" };
  const { orgId } = parsed.data;

  const inspected = inspectInvoiceFile(input.file);
  if (!inspected.ok) return { ok: false, reason: inspected.reason };

  const { repo } = deps;
  let pending: PendingResult;
  try {
    pending = await repo.createPending({
      orgId,
      fileName: inspected.displayName,
      contentType: inspected.contentType,
      sizeBytes: inspected.sizeBytes,
      sha256: inspected.sha256,
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!pending.ok) return createFailure(pending.code, pending.detail);

  let failure: UploadFailure = "unavailable";
  try {
    const stored = await repo.storeFile(pending.path, input.file.bytes, inspected.contentType);
    if (!stored.error) {
      const finished = await repo.finish(pending.invoiceId);
      if (!finished.error) return { ok: true, invoiceId: pending.invoiceId };
      // `not_found`: the pending row no longer exists for this person. It is not the stale-upload release: that only
      // drops pending rows whose file is NOT stored, and this file was just stored. So something else removed the row;
      // the person is asked to try again and the cleanup below removes the stored file. `forbidden`: removed from the
      // organization while uploading.
      if (finished.error.message === "not_found") failure = "try_again";
      if (finished.error.message === "forbidden") failure = "forbidden";
    }
  } catch {
    // Falls through to cleanup.
  }

  await cleanUp(repo, pending.invoiceId, pending.path, deps.sleep ?? defaultSleep);
  return { ok: false, reason: failure };
}

// ---------------------------------------------------------------------------------------------
// Reading invoices (spec 002 T4)
// ---------------------------------------------------------------------------------------------

/** A finished upload: `uploaded` until its approval run starts, then where that run has taken it (spec 004 rule 18). */
export type InvoiceStatus = "uploaded" | "processing" | "awaiting_approval" | "approved" | "rejected" | "needs_attention";

export type InvoiceSummary = {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  /** Null when the uploader has since deleted their account. */
  uploaderEmail: string | null;
  uploadedAt: string;
  status: InvoiceStatus;
};

export type InvoiceDetail = InvoiceSummary & { orgId: string; sha256: string };

/** What the reading side needs from the data layer. Implemented in repo.ts, faked in tests. */
export interface InvoiceQueryRepo {
  /** One page of finished invoices (newest first) and the total number of them. Throws on database errors. */
  list(orgId: string, page: number): Promise<{ rows: InvoiceSummary[]; total: number }>;
  /** A finished invoice the caller may see, or null. Throws on database errors. */
  find(invoiceId: string): Promise<InvoiceDetail | null>;
  /**
   * A short-lived link to the stored file that forces a download under `fileName`, or null if storage refuses.
   * Storage lets only members of the organization in the path sign one.
   */
  signDownload(path: string, fileName: string, seconds: number): Promise<{ url: string } | null>;
}

export type InvoicePage = {
  rows: InvoiceSummary[];
  page: number;
  total: number;
  totalPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** True when the requested page was past the end, so `page` is the last page instead (the caller redirects). */
  clamped: boolean;
};

/** A page of an organization's invoices. A bad page number means page 1; a bad organization id is a bug and throws. */
export async function listInvoices(
  input: { orgId: unknown; page: unknown },
  deps: { repo: InvoiceQueryRepo },
): Promise<InvoicePage> {
  const orgId = orgIdSchema.parse(input.orgId);
  let page = pageSchema.parse(input.page);

  let current = await deps.repo.list(orgId, page);
  let clamped = false;
  if (current.rows.length === 0 && page > 1) {
    // Past the end. An empty page carries no total (the database returns it on each row), so ask page 1 for the
    // real total and show the last page instead of "0 invoices".
    const first = await deps.repo.list(orgId, 1);
    page = Math.max(1, Math.ceil(first.total / PAGE_SIZE));
    current = page === 1 ? first : await deps.repo.list(orgId, page);
    clamped = true;
  }

  const { rows, total } = current;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return { rows, page, total, totalPages, hasPrevious: page > 1, hasNext: page < totalPages, clamped };
}

/** One invoice, or null for an unknown id, another organization's invoice or a pending upload. */
export async function getInvoice(
  input: { invoiceId: unknown },
  deps: { repo: InvoiceQueryRepo },
): Promise<InvoiceDetail | null> {
  const id = invoiceIdSchema.safeParse(input.invoiceId);
  if (!id.success) return null;
  return deps.repo.find(id.data);
}

/** How long a download link works (spec 002 rule 7). */
export const DOWNLOAD_LINK_SECONDS = 60;

export type DownloadResult =
  | { ok: true; url: string }
  | { ok: false; reason: "not_found" }
  /** `stage`: which step failed (looking the invoice up, or signing the link), for the log. Never the link itself. */
  | { ok: false; reason: "unavailable"; stage: "find" | "sign" };

/**
 * A 60-second link to an invoice's original file. Only for an invoice the caller can see (row security) that
 * belongs to `orgId`, the organization the caller reached the page through: anything else is `not_found`, the
 * same answer as for an id that does not exist. The link is never stored or rendered; the caller redirects to it.
 * Never throws.
 */
export async function getDownloadLink(
  input: { orgId: unknown; invoiceId: unknown },
  deps: { repo: InvoiceQueryRepo; seconds?: number },
): Promise<DownloadResult> {
  const orgId = orgIdSchema.safeParse(input.orgId);
  const invoiceId = invoiceIdSchema.safeParse(input.invoiceId);
  if (!orgId.success || !invoiceId.success) return { ok: false, reason: "not_found" };

  let stage: "find" | "sign" = "find";
  try {
    const invoice = await deps.repo.find(invoiceId.data);
    if (!invoice || invoice.orgId !== orgId.data) return { ok: false, reason: "not_found" };

    stage = "sign";
    const signed = await deps.repo.signDownload(
      `${invoice.orgId}/${invoice.id}`,
      downloadName(invoice.fileName, invoice.contentType),
      deps.seconds ?? DOWNLOAD_LINK_SECONDS,
    );
    return signed ? { ok: true, url: signed.url } : { ok: false, reason: "unavailable", stage };
  } catch {
    return { ok: false, reason: "unavailable", stage };
  }
}

// ---------------------------------------------------------------------------------------------
// Deleting an invoice (spec 002 T6)
// ---------------------------------------------------------------------------------------------

/** What deleting needs from the data layer. Implemented in repo.ts, faked in tests. */
export interface InvoiceDeleteRepo {
  /** A finished invoice the caller may see, or null. Throws on database errors. */
  find(invoiceId: string): Promise<InvoiceDetail | null>;
  /** `delete_invoice`: removes the row for an owner or admin of a finished invoice; otherwise a stable error code. */
  deleteRow(invoiceId: string): Promise<{ error: RepoError }>;
  /** Removes a stored file. `removed: false` with no error means nothing was removed (it may be gone, or refused). */
  removeFile(path: string): Promise<{ removed: boolean; error: RepoError }>;
  /** Whether the file is still stored: true or false, or null when that cannot be told. */
  fileExists(path: string): Promise<boolean | null>;
}

export type DeleteFailure = "invalid_input" | "forbidden" | "not_found" | "not_deletable" | "unavailable";

export type DeleteResult =
  /**
   * `fileRemoved: false`: the invoice is gone but its file is still in storage (or could not be confirmed gone). It
   * is not counted or listed any more; the caller must tell the person, with `orgId/invoiceId`, so it can be removed.
   */
  | { ok: true; invoiceId: string; fileRemoved: boolean }
  | { ok: false; reason: DeleteFailure };

const DELETE_CODES: Record<string, DeleteFailure> = {
  not_found: "not_found",
  forbidden: "forbidden",
  not_deletable: "not_deletable",
};

/**
 * Deletes an invoice and its file. Owner or admin only (checked here and again by `delete_invoice`). The ROW goes
 * first, then the file: storage lets an owner or admin remove a file only once no invoice row accounts for it, so
 * the order is not a choice. If the file cannot be removed after one retry the invoice is still deleted (the person
 * asked for it to be gone, and it no longer counts or shows); the leftover file is reported to the caller, never hidden.
 * Never throws.
 */
export async function deleteInvoice(
  input: { orgId: unknown; invoiceId: unknown },
  actor: { role: OrgRole },
  deps: { repo: InvoiceDeleteRepo; sleep?: Sleep },
): Promise<DeleteResult> {
  if (!canDeleteInvoice(actor.role)) return { ok: false, reason: "forbidden" };

  const orgId = orgIdSchema.safeParse(input.orgId);
  const invoiceId = invoiceIdSchema.safeParse(input.invoiceId);
  if (!orgId.success || !invoiceId.success) return { ok: false, reason: "invalid_input" };

  const { repo } = deps;
  let invoice: InvoiceDetail | null;
  try {
    invoice = await repo.find(invoiceId.data);
    if (!invoice || invoice.orgId !== orgId.data) return { ok: false, reason: "not_found" };

    const deleted = await repo.deleteRow(invoice.id);
    if (deleted.error) return { ok: false, reason: DELETE_CODES[deleted.error.message ?? ""] ?? "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  const path = `${invoice.orgId}/${invoice.id}`;
  const sleep = deps.sleep ?? defaultSleep;
  try {
    let removal = await repo.removeFile(path);
    if (removal.error) {
      await sleep(RETRY_DELAY_MS);
      removal = await repo.removeFile(path);
    }
    if (removal.error) return { ok: true, invoiceId: invoice.id, fileRemoved: false };
    if (removal.removed) return { ok: true, invoiceId: invoice.id, fileRemoved: true };
    // Nothing was removed and nothing failed. Storage answers an empty list both when the file was already gone and
    // when the delete was refused (row security), so look before saying it is gone.
    return { ok: true, invoiceId: invoice.id, fileRemoved: (await repo.fileExists(path)) === false };
  } catch {
    return { ok: true, invoiceId: invoice.id, fileRemoved: false };
  }
}
