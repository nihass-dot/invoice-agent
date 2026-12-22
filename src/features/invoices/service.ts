import { inspectInvoiceFile } from "./file";
import { invoiceIdSchema, uploadInputSchema } from "./schema";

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
      // `not_found`: the pending row was released while a slow upload ran. `forbidden`: removed from the organization.
      if (finished.error.message === "not_found") failure = "try_again";
      if (finished.error.message === "forbidden") failure = "forbidden";
    }
  } catch {
    // Falls through to cleanup.
  }

  await cleanUp(repo, pending.invoiceId, pending.path, deps.sleep ?? defaultSleep);
  return { ok: false, reason: failure };
}
