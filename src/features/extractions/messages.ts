import type { ExtractionFailure } from "./service";

/** What the person sees for each way a run can end badly. Plain words, no internal codes (spec 003 rule 11). */
export const EXTRACTION_MESSAGES: Record<ExtractionFailure, string> = {
  invalid_input: "That request was not valid. Reload the page and try again.",
  forbidden: "You do not have permission to read invoices in this organization.",
  not_found: "This invoice no longer exists.",
  run_in_progress: "A reading of this invoice is already running. Wait for it to finish, then check the history below.",
  too_many_running: "You already have two invoices being read. Wait for one to finish, then try again.",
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
