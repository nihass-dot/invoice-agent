import type { StoredErrorCode } from "./schema";

/** Why a reading failed, or why another one was refused. */
type ExtractionFailure =
  | "invalid_input"
  | "forbidden"
  | "not_found"
  | "run_in_progress"
  | "invoice_run_limit"
  | "daily_limit"
  | StoredErrorCode;

/** What the person sees for each way a run can end badly. Plain words, no internal codes (spec 003 rule 11). */
export const EXTRACTION_MESSAGES: Record<ExtractionFailure, string> = {
  invalid_input: "That request was not valid. Reload the page and try again.",
  forbidden: "You do not have permission to read invoices in this organization.",
  not_found: "This invoice no longer exists.",
  run_in_progress: "A reading of this invoice is already running. Wait for it to finish, then check the history below.",
  invoice_run_limit: "This invoice has already been read three times. Use the latest result, or ask an owner or admin for help.",
  daily_limit: "This organization has used its 50 readings for today. Try again tomorrow (the day changes at midnight UTC).",
  file_mismatch: "The stored file is not what was uploaded, so it was not read. Upload the invoice again.",
  file_refused: "This file could not be read: it may be encrypted, damaged, too large, or have too many pages (10 at most).",
  provider_unavailable: "The reading service is not available right now. This did not use up one of your three tries. Please try again shortly.",
  provider_quota: "The reading service has reached its limit for now. This did not use up one of your three tries. Please try again later.",
  invalid_answer: "The reading service gave an answer that could not be used. Please try again, or enter the details by hand.",
  timed_out: "Reading the invoice took too long and was stopped. Please try again.",
  internal_error: "Something went wrong and the invoice was not read. Please try again shortly.",
};

/** The message for a run that finished but looked wrong somewhere. */
export const NEEDS_REVIEW_MESSAGE = "The invoice was read, but some details look wrong. Check the highlighted problems below.";

/** What each run status is called on the page. */
export const STATUS_LABELS = {
  running: "Reading...",
  succeeded: "Read",
  needs_review: "Needs review",
  failed: "Failed",
} as const;

/**
 * Plain-words versions of the fixed problem words the agent reports (spec 003 rule 6). Anything else, which only a
 * tampered answer could contain, gets the generic line: the stored word itself is never shown.
 */
export const PROBLEM_MESSAGES: Record<string, string> = {
  negative_total: "The total is negative. This may be a credit note.",
  negative_tax: "The tax is negative.",
  tax_exceeds_total: "The tax is larger than the total.",
  invoice_date_out_of_range: "The invoice date is before 1990 or more than two years ahead.",
  due_date_out_of_range: "The due date is before 1990 or more than two years ahead.",
  due_before_invoice: "The due date is before the invoice date.",
  unknown_currency: "The currency code is not one we recognise.",
  invoice_date_unreadable: "The invoice date could not be read as a real date.",
  due_date_unreadable: "The due date could not be read as a real date.",
  currency_unreadable: "The currency could not be read.",
  vendor_name_unreadable: "The vendor name could not be read.",
  invoice_number_unreadable: "The invoice number could not be read.",
  vendor_name_truncated: "The vendor name was too long and was cut short.",
  invoice_number_truncated: "The invoice number was too long and was cut short.",
  vendor_name_cleaned: "Hidden or unusual characters were removed from the vendor name.",
  invoice_number_cleaned: "Hidden or unusual characters were removed from the invoice number.",
  total_out_of_range: "The total was too large to be real and was left out.",
  tax_out_of_range: "The tax was too large to be real and was left out.",
  confidence_missing: "For some details the reader gave no confidence, so it is shown as 0%.",
  no_fields_found: "Nothing could be read from this file.",
};
export const UNKNOWN_PROBLEM_MESSAGE = "Something else about this reading looked wrong.";

export function problemMessage(problem: string): string {
  return Object.hasOwn(PROBLEM_MESSAGES, problem) ? PROBLEM_MESSAGES[problem] : UNKNOWN_PROBLEM_MESSAGE;
}

/** The message for a run that ended as failed, from the code stored with it. */
export function failedRunMessage(errorCode: string | null): string {
  return Object.hasOwn(EXTRACTION_MESSAGES, errorCode ?? "") ? EXTRACTION_MESSAGES[errorCode as keyof typeof EXTRACTION_MESSAGES] : EXTRACTION_MESSAGES.internal_error;
}
