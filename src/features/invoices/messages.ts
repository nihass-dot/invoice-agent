import { formatUploadedAt } from "./format";
import type { DeleteFailure, UploadFailure } from "./service";

/** What the person sees for each way an upload can fail. Plain words, no internal codes. */
export const UPLOAD_MESSAGES: Record<UploadFailure, string> = {
  invalid_input: "That upload was not valid. Reload the page and try again.",
  empty: "That file is empty. Choose a PDF, PNG or JPEG invoice.",
  too_large: "That file is larger than 4 MB. Choose a smaller PDF, PNG or JPEG.",
  unsupported_type: "Only PDF, PNG and JPEG files can be uploaded, and this file's content is not one of those.",
  duplicate: "This file has already been uploaded to this organization.",
  duplicate_in_progress:
    "This file is already being uploaded. Wait a minute, then check the invoice list. If this keeps happening, ask an owner or admin for help.",
  too_many_pending:
    "You already have several uploads in progress. Wait for them to finish, then try again. If none are running, ask an owner or admin for help.",
  invoice_limit: "This organization has uploaded its 200 invoices for this month. You can upload again from the 1st of next month (UTC).",
  storage_limit: "This organization's files take up all of its 200 MB, so this file cannot be uploaded. A new month does not free any space.",
  storage_full: "Uploads are paused because the service's storage is full. Tell the person who runs it.",
  forbidden: "You do not have permission to upload invoices to this organization.",
  try_again: "The upload took too long and was cancelled. Please try again.",
  unavailable: "Something went wrong. Check the invoice list before trying again, in case the upload did finish.",
};

/** The duplicate message, saying when and by whom the first copy was uploaded when that is known (spec rule 4). */
export function duplicateMessage(first: { uploaderEmail: string | null; uploadedAt: string } | null): string {
  if (!first) return UPLOAD_MESSAGES.duplicate;
  const who = first.uploaderEmail ?? "a former member";
  return `This file was already uploaded by ${who} on ${formatUploadedAt(first.uploadedAt)}.`;
}

/** What the person sees when a delete fails. */
export const DELETE_MESSAGES: Record<DeleteFailure, string> = {
  invalid_input: "That request was not valid. Reload the page and try again.",
  forbidden: "Only an owner or admin can delete an invoice.",
  not_found: "This invoice no longer exists.",
  not_deletable: "This invoice has already moved on and can no longer be deleted.",
  unavailable: "Something went wrong and the invoice was not deleted. Please try again shortly.",
};
