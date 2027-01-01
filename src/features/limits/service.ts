import { createHash } from "node:crypto";
import { IDEMPOTENCY_TTL_MS, LIMITS, SIGN_IN_LIMITS, type LimitedAction, type SignInAction, type Window } from "./policy";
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
  onUnavailable?: (action: LimitedAction | SignInAction) => void;
};

export type LimitCheck = { ok: true } | { ok: false; reason: "rate_limited"; scope: "user" | "org" };

const PENDING = "pending";

type ScopedWindow<Scope> = { scope: Scope; id: string; window: Window };

/**
 * Counts one request in each window in turn and names the first that already held its maximum; later windows are then
 * not touched. Null when none did, when there is no Redis, or when Redis fails. Never throws.
 */
async function firstFullWindow<Scope extends string>(
  action: LimitedAction | SignInAction,
  windows: ScopedWindow<Scope>[],
  deps: LimitDeps,
): Promise<Scope | null> {
  const { store } = deps;
  if (!store) return null;
  const now = (deps.now ?? Date.now)();
  const newId = deps.newId ?? (() => crypto.randomUUID());
  try {
    for (const { scope, id, window } of windows) {
      const hits = await store.hit(`rl:${action}:${scope}:${id}`, window.windowMs, now, newId());
      if (hits > window.max) return scope;
    }
    return null;
  } catch {
    deps.onUnavailable?.(action);
    return null;
  }
}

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
  const scope = await firstFullWindow(
    action,
    [
      { scope: "user" as const, id: who.userId, window: LIMITS[action].user },
      { scope: "org" as const, id: who.orgId, window: LIMITS[action].org },
    ],
    deps,
  );
  return scope ? { ok: false, reason: "rate_limited", scope } : { ok: true };
}

/** Redis keeps no readable addresses. The hash can still be checked against a guess, so it is not anonymous. */
const hashed = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * Counts one sign-in request against the visitor's address, then the email address (spec 008 rule 7). Names the limit
 * that refuses it, or null when it may go ahead. An unknown value is not counted.
 */
export function signInLimitReached(
  action: SignInAction,
  who: { clientAddress: string | null; email: string | null },
  deps: LimitDeps,
): Promise<"client" | "email" | null> {
  const windows: ScopedWindow<"client" | "email">[] = [];
  if (who.clientAddress) windows.push({ scope: "client", id: hashed(who.clientAddress), window: SIGN_IN_LIMITS[action].client });
  if (who.email) windows.push({ scope: "email", id: hashed(who.email), window: SIGN_IN_LIMITS[action].email });
  return firstFullWindow(action, windows, deps);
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
