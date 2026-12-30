import { z } from "zod";

export const invoiceIdSchema = z.uuid();

/** The codes the database stores for a failed run (spec 003 T1). */
export const STORED_ERROR_CODES = [
  "file_mismatch",
  "file_refused",
  "provider_unavailable",
  "provider_quota",
  "invalid_answer",
  "timed_out",
  "internal_error",
] as const;
export type StoredErrorCode = (typeof STORED_ERROR_CODES)[number];
