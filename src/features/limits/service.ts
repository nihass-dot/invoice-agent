import { IDEMPOTENCY_TTL_MS, LIMITS, type LimitedAction } from "./policy";
import { idempotencyKeySchema } from "./schema";

/** What the limits need from Redis. Implemented in store.ts, faked in tests. Every method may throw. */
export interface LimitStore {
  /** Records one hit (`member`, at `now`) in a sliding window and returns how many hits the window holds now. */
  hit(key: string, windowMs: number, now: number, member: string): Promise<number>;
  /** Sets `key` to `value` only if it is absent, expiring after `ttlMs`. True if it was set. */
  claim(key: string, value: string, ttlMs: number): Promise<boolean>;
  get(key: string): Promise<string | null>;
  /** Overwrites `key`, keeping it for `ttlMs`. */
  put(key: string, value: string, ttlMs: number): Promise<void>;
  remove(key: string): Promise<void>;
}

export type LimitDeps = {
  /** Null when no Redis is configured: nothing is limited and keys are not remembered. */
  store: LimitStore | null;
  now?: () => number;
  /** A unique id for one hit (so two hits in the same millisecond both count). */
  newId?: () => string;
  /** Called when Redis fails or is slow: the request goes ahead (spec 008 rule 4). */
  onUnavailable?: (action: LimitedAction) => void;
};

export type LimitCheck = { ok: true } | { ok: false; reason: "rate_limited"; scope: "user" | "org" };

const PENDING = "pending";

/**
 * Counts one request against the person's limit, then the organization's (spec 008 rules 1 and 2). Refused when either
 * window already holds its maximum. If Redis fails the request is allowed: the database limits still apply. Never
 * throws.
 */
export async function checkLimits(
  action: LimitedAction,
  who: { userId: string; orgId: string },
  deps: LimitDeps,
): Promise<LimitCheck> {
  const { store } = deps;
  if (!store) return { ok: true };
  const now = (deps.now ?? Date.now)();
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const limits = LIMITS[action];
  try {
    const userHits = await store.hit(`rl:${action}:user:${who.userId}`, limits.user.windowMs, now, newId());
    if (userHits > limits.user.max) return { ok: false, reason: "rate_limited", scope: "user" };
    const orgHits = await store.hit(`rl:${action}:org:${who.orgId}`, limits.org.windowMs, now, newId());
    if (orgHits > limits.org.max) return { ok: false, reason: "rate_limited", scope: "org" };
    return { ok: true };
  } catch {
    deps.onUnavailable?.(action);
    return { ok: true };
  }
}

export type Idempotent<R> =
  | { kind: "fresh"; result: R }
  /** The same submission was answered before: its answer, with no second side effect. */
  | { kind: "replay"; result: R }
  /** The same submission is still being handled. */
  | { kind: "in_progress" };

/**
 * Runs `run` once per idempotency key (spec 008 rule 3). The key is the form's one-time key, scoped to the action,
 * organization and person, so nobody else's answer can be replayed. A second request with the same key within 10
 * minutes gets the first answer (or `in_progress`) without running again. No key, an invalid key or no Redis: `run`
 * simply runs. If Redis fails, `run` runs (fail open). `run` must not throw; if it does, the key is released.
 */
export async function withIdempotency<R>(
  action: LimitedAction,
  who: { userId: string; orgId: string },
  rawKey: unknown,
  run: () => Promise<R>,
  deps: LimitDeps & { isResult?: (value: unknown) => value is R },
): Promise<Idempotent<R>> {
  const parsed = idempotencyKeySchema.safeParse(rawKey);
  const { store } = deps;
  if (!store || !parsed.success) return { kind: "fresh", result: await run() };
  const key = `idem:${action}:${who.orgId}:${who.userId}:${parsed.data}`;

  let claimed: boolean;
  try {
    claimed = await store.claim(key, PENDING, IDEMPOTENCY_TTL_MS);
  } catch {
    deps.onUnavailable?.(action);
    return { kind: "fresh", result: await run() };
  }

  if (!claimed) {
    try {
      const stored = await store.get(key);
      if (stored === null || stored === PENDING) return { kind: "in_progress" };
      const value: unknown = JSON.parse(stored);
      if (!deps.isResult || deps.isResult(value)) return { kind: "replay", result: value as R };
      return { kind: "in_progress" };
    } catch {
      deps.onUnavailable?.(action);
      return { kind: "in_progress" }; // the first request holds the key: never run twice
    }
  }

  let result: R;
  try {
    result = await run();
  } catch (error) {
    await store.remove(key).catch(() => undefined);
    throw error;
  }
  try {
    await store.put(key, JSON.stringify(result), IDEMPOTENCY_TTL_MS);
  } catch {
    deps.onUnavailable?.(action); // the answer was given; a repeat now sees `in_progress` until the key expires
  }
  return { kind: "fresh", result };
}
