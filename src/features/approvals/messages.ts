import type { ApprovalBlock } from "./permissions";
import { EXTRACTION_MESSAGES } from "../extractions/messages";
import type { CorrectionFailure, DecisionFailure, ReadingRequestFailure, ReopenFailure } from "./service";

/** What the person sees when a decision is refused. Plain words, no internal codes. */
export const DECISION_MESSAGES: Record<DecisionFailure, string> = {
  invalid_input: "That request was not valid. Reload the page and try again.",
  forbidden: "You do not have permission to approve or reject invoices in this organization.",
  not_found: "This approval no longer exists.",
  stale_extraction: "This invoice changed while you were looking at it. Check the details again, then decide.",
  own_invoice: "You uploaded this invoice, so someone else has to approve it. You can still reject it.",
  missing_total: "This invoice has no total or no currency, so it cannot be approved as it stands. Correct the details, or reject it.",
  negative_total: "The total is negative, so this looks like a credit note. It can only be rejected.",
  reason_required: "Write a short reason for rejecting this invoice.",
  reason_too_long: "The reason is too long. Use 500 characters or fewer.",
  already_approved: "This invoice was already approved. Nothing was changed.",
  already_rejected: "This invoice was already rejected. Nothing was changed.",
  already_expired: "The time to decide on this invoice has run out. Nothing was changed.",
  already_decided: "Someone else just decided on this invoice. Nothing was changed.",
  unavailable: "We couldn't confirm that your decision was saved. Reload the page to see where this invoice stands.",
};

export const blockMessage = (block: ApprovalBlock): string => DECISION_MESSAGES[block];

export const SETTINGS_MESSAGES = {
  forbidden: "Only owners and admins can change these settings.",
  invalid: "Some settings need another look. Nothing was saved.",
  unavailable: "We couldn't reach the server, so the settings may not have been saved. Reload the page to check.",
} as const;

/** What the person sees after correcting the values of a waiting invoice (rule 24). */
export const CORRECTION_MESSAGES: Record<CorrectionFailure | "done", string> = {
  done: "Correction saved. What was read is shown below each value that changed.",
  invalid_input: "That request was not valid. Reload the page and try again.",
  invalid: "Some details need another look. Nothing was saved.",
  forbidden: "You do not have permission to correct invoices in this organization.",
  not_found: "This approval no longer exists.",
  own_invoice: "You uploaded this invoice, so someone else has to correct it.",
  stale_extraction: "The details changed while you were looking at them. Nothing was saved. Check them again below.",
  nothing_changed: "These are the details that were there already. Nothing was saved.",
  correction_limit: "This invoice has been corrected 10 times, which is the most. Approve or reject it as it stands.",
  already_decided: "Somebody already decided on this invoice, or its time ran out. Nothing was saved.",
  unavailable: "We couldn't confirm that the correction was saved. Reload the page to see the details as they are now.",
};

/** What the person sees after opening an invoice again (rule 13). */
export const REOPEN_MESSAGES: Record<ReopenFailure | "done", string> = {
  done: "The invoice is open again and will come up for a decision.",
  invalid_input: "That request was not valid. Reload the page and try again.",
  forbidden: "You do not have permission to open this invoice again.",
  not_found: "This invoice no longer exists.",
  not_reopenable: "This invoice cannot be opened again. It may already have been opened once.",
  reason_required: "Write a short reason for opening it again.",
  reason_too_long: "The reason is too long. Use 500 characters or fewer.",
  unavailable: "We couldn't confirm that the invoice was opened again. Reload the page and look at the timeline.",
};

/** What the person sees after asking for another reading (rule 14). */
export const READING_REQUEST_MESSAGES: Record<ReadingRequestFailure | "asked" | "already_asked", string> = {
  asked: "Another reading was asked for. Reload the page in a minute to see the result.",
  already_asked: "Another reading was already asked for and has not started yet. Reload the page in a minute.",
  invalid_input: EXTRACTION_MESSAGES.invalid_input,
  forbidden: EXTRACTION_MESSAGES.forbidden,
  not_found: EXTRACTION_MESSAGES.not_found,
  run_in_progress: EXTRACTION_MESSAGES.run_in_progress,
  invoice_run_limit: EXTRACTION_MESSAGES.invoice_run_limit,
  daily_limit: EXTRACTION_MESSAGES.daily_limit,
  values_corrected: "A person has corrected the details of this invoice, so it is not read again.",
  not_waiting: "This invoice is not waiting for a decision any more, so it cannot be read again.",
  unavailable: "We couldn't confirm that another reading was asked for. Reload the page and look at the timeline.",
};

/** Why the rules sent an invoice to a person (spec 004 rule 5). */
export const RULE_REASONS: Record<string, string> = {
  auto_disabled: "Automatic approval is switched off, so a person decides on every invoice.",
  extraction_failed: "The invoice could not be read.",
  member_recorded: "A member started the reading, so it cannot be used for an automatic approval.",
  needs_review: "Some details in the reading looked wrong.",
  missing_vendor: "No vendor name was found.",
  missing_total: "No total was found.",
  negative_total: "The total is negative.",
  zero_total: "The total is zero.",
  missing_currency: "No currency was found.",
  other_currency: "It is not in your organization's currency.",
  above_limit: "The total is above the limit for automatic approval.",
  above_daily_limit: "With this invoice, more would be approved automatically today than your settings allow.",
  low_confidence: "The reader was not sure enough about the details.",
  reopened: "An owner or admin opened it again, so a person decides.",
  possible_duplicate: "Another invoice here has the same vendor, invoice number and total. Check it is not the same bill.",
};
export const ruleReason = (reason: string): string =>
  Object.hasOwn(RULE_REASONS, reason) ? RULE_REASONS[reason] : "Something about this invoice needs a person to look at it.";
