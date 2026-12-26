/**
 * Spec 008: request limits per person and per organization (sliding window), and how long an idempotency key is
 * remembered. These sit in front of the database limits of specs 002 and 003, which stay as they are.
 */
export type LimitedAction = "upload" | "extraction";

export type Window = { max: number; windowMs: number };

export const LIMITS: Record<LimitedAction, { user: Window; org: Window }> = {
  upload: { user: { max: 10, windowMs: 60_000 }, org: { max: 30, windowMs: 60_000 } },
  extraction: { user: { max: 5, windowMs: 60_000 }, org: { max: 20, windowMs: 60_000 } },
};

/** A repeated submission with the same key within this time gets the first answer (10 minutes). */
export const IDEMPOTENCY_TTL_MS = 10 * 60_000;

/** A Redis call that takes longer than this counts as Redis being unavailable (the request goes ahead). */
export const STORE_TIMEOUT_MS = 500;
