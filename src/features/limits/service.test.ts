import { describe, expect, it, vi } from "vitest";
import { rateLimitMessage } from "./messages";
import { IDEMPOTENCY_TTL_MS, LIMITS, SIGN_IN_LIMITS } from "./policy";
import { checkLimits, signInLimitReached, withIdempotency, type LimitStore } from "./service";

/** An in-memory store with Redis's semantics for the five calls the limits use. */
function memoryStore() {
  const windows = new Map<string, { score: number; member: string }[]>();
  const values = new Map<string, { value: string; expires: number }>();
  let clock = 0;
  const store: LimitStore = {
    async hit(key, windowMs, now, member) {
      const kept = (windows.get(key) ?? []).filter((entry) => entry.score > now - windowMs);
      kept.push({ score: now, member });
      windows.set(key, kept);
      return kept.length;
    },
    async claim(key, value, ttlMs) {
      const current = values.get(key);
      if (current && current.expires > clock) return false;
      values.set(key, { value, expires: clock + ttlMs });
      return true;
    },
    async get(key) {
      const current = values.get(key);
      return current && current.expires > clock ? current.value : null;
    },
    async put(key, value, ttlMs) {
      values.set(key, { value, expires: clock + ttlMs });
    },
    async remove(key) {
      values.delete(key);
    },
  };
  return { store, windows, values, advance: (ms: number) => (clock += ms) };
}

const broken: LimitStore = {
  hit: async () => {
    throw new Error("ECONNREFUSED");
  },
  claim: async () => {
    throw new Error("ECONNREFUSED");
  },
  get: async () => {
    throw new Error("ECONNREFUSED");
  },
  put: async () => {
    throw new Error("ECONNREFUSED");
  },
  remove: async () => {
    throw new Error("ECONNREFUSED");
  },
};

const A = { userId: "u-a", orgId: "org-1" };
const B = { userId: "u-b", orgId: "org-1" };
const KEY = "8f3b8f0e-2b1a-4c51-9a1e-1f2d3c4b5a69";
let seq = 0;
const ids = () => `hit-${seq++}`;

describe("checkLimits", () => {
  it("allows a person's 10th upload in a minute and refuses the 11th", async () => {
    const { store } = memoryStore();
    for (let i = 0; i < LIMITS.upload.user.max; i++) {
      expect(await checkLimits("upload", A, { store, now: () => 1_000 + i, newId: ids }), `upload ${i + 1}`).toEqual({ ok: true });
    }
    expect(await checkLimits("upload", A, { store, now: () => 2_000, newId: ids })).toEqual({ ok: false, reason: "rate_limited", scope: "user" });
  });

  it("frees the person's limit once the window has passed (sliding window)", async () => {
    const { store } = memoryStore();
    for (let i = 0; i < 10; i++) await checkLimits("upload", A, { store, now: () => 0, newId: ids });
    expect((await checkLimits("upload", A, { store, now: () => 59_999, newId: ids })).ok).toBe(false);
    expect((await checkLimits("upload", A, { store, now: () => 120_001, newId: ids })).ok).toBe(true);
  });

  it("refuses an organization's 31st upload in a minute, whoever sends it", async () => {
    const { store } = memoryStore();
    const people = Array.from({ length: 4 }, (_, i) => ({ userId: `u-${i}`, orgId: "org-busy" }));
    let allowed = 0;
    for (let i = 0; i < 31; i++) {
      const result = await checkLimits("upload", people[i % 4], { store, now: () => 5_000, newId: ids });
      if (result.ok) allowed++;
      else expect(result).toEqual({ ok: false, reason: "rate_limited", scope: "org" });
    }
    expect(allowed).toBe(LIMITS.upload.org.max);
  });

  it("keeps people, organizations and actions apart", async () => {
    const { store } = memoryStore();
    for (let i = 0; i < 10; i++) await checkLimits("upload", A, { store, now: () => 0, newId: ids });
    expect((await checkLimits("upload", A, { store, now: () => 1, newId: ids })).ok).toBe(false);
    expect((await checkLimits("upload", B, { store, now: () => 1, newId: ids })).ok).toBe(true); // another person
    expect((await checkLimits("upload", { userId: "u-a", orgId: "org-2" }, { store, now: () => 1, newId: ids })).ok).toBe(false); // the same person elsewhere
    expect((await checkLimits("extraction", A, { store, now: () => 1, newId: ids })).ok).toBe(true); // another action
  });

  it("limits extraction starts at 5 per person per minute", async () => {
    const { store } = memoryStore();
    for (let i = 0; i < LIMITS.extraction.user.max; i++) expect((await checkLimits("extraction", A, { store, now: () => i, newId: ids })).ok).toBe(true);
    expect(await checkLimits("extraction", A, { store, now: () => 10, newId: ids })).toMatchObject({ ok: false, scope: "user" });
  });

  it("does not count against the organization when the person is already refused", async () => {
    const { store, windows } = memoryStore();
    for (let i = 0; i < 11; i++) await checkLimits("upload", A, { store, now: () => 0, newId: ids });
    expect(windows.get("rl:upload:org:org-1")).toHaveLength(10);
  });

  it("allows the request and reports it when Redis fails (the database limits still apply)", async () => {
    const onUnavailable = vi.fn();
    expect(await checkLimits("upload", A, { store: broken, onUnavailable })).toEqual({ ok: true });
    expect(onUnavailable).toHaveBeenCalledWith("upload");
  });

  it("allows everything when no Redis is configured", async () => {
    expect(await checkLimits("extraction", A, { store: null })).toEqual({ ok: true });
  });
});

describe("signInLimitReached", () => {
  const someone = { clientAddress: "203.0.113.7", email: "a@example.com" };

  it("refuses an email address over its limit from any visitor, and no other address", async () => {
    const { store } = memoryStore();
    const attempt = (n: number, email = "a@example.com") =>
      signInLimitReached("sign_in_code", { clientAddress: `203.0.113.${n}`, email }, { store, now: () => 1_000, newId: ids });
    for (let i = 0; i < SIGN_IN_LIMITS.sign_in_code.email.max; i++) expect(await attempt(i)).toBeNull();
    expect(await attempt(99)).toBe("email");
    expect(await attempt(99, "b@example.com")).toBeNull();
  });

  it("refuses a visitor who tries many email addresses, without counting against the last ones", async () => {
    const { store, windows } = memoryStore();
    const { max } = SIGN_IN_LIMITS.sign_in_email.client;
    const attempt = (n: number) =>
      signInLimitReached("sign_in_email", { ...someone, email: `p${n}@example.com` }, { store, now: () => 1_000, newId: ids });
    for (let i = 0; i < max; i++) expect(await attempt(i)).toBeNull();
    expect(await attempt(max)).toBe("client");
    expect([...windows.keys()].filter((key) => key.startsWith("rl:sign_in_email:email:"))).toHaveLength(max);
  });

  it("stays below what Supabase allows our server for one visitor", () => {
    for (const { client } of Object.values(SIGN_IN_LIMITS)) expect(client.max).toBeLessThan(30);
  });

  it("lets a person in again after the window", async () => {
    const { store } = memoryStore();
    const attempt = (now: number) => signInLimitReached("sign_in_email", { clientAddress: null, email: "a@example.com" }, { store, now: () => now, newId: ids });
    for (let i = 0; i <= SIGN_IN_LIMITS.sign_in_email.email.max; i++) await attempt(0);
    expect(await attempt(SIGN_IN_LIMITS.sign_in_email.email.windowMs + 1)).toBeNull();
  });

  it("keeps no readable address in Redis", async () => {
    const { store, windows } = memoryStore();
    await signInLimitReached("sign_in_email", someone, { store, newId: ids });
    expect(windows.size).toBe(2);
    expect([...windows.keys()].join()).not.toMatch(/example|203\.0/);
  });

  it("lets everyone through without Redis or when it fails, and reports the failure", async () => {
    const onUnavailable = vi.fn();
    expect(await signInLimitReached("sign_in_code", someone, { store: null })).toBeNull();
    expect(await signInLimitReached("sign_in_code", someone, { store: broken, onUnavailable })).toBeNull();
    expect(onUnavailable).toHaveBeenCalledWith("sign_in_code");
  });
});

describe("withIdempotency", () => {
  it("runs once for a key and replays the first answer for a repeat", async () => {
    const { store } = memoryStore();
    const run = vi.fn(async () => ({ status: "done", invoiceId: "inv-1" }));
    expect(await withIdempotency("upload", A, KEY, run, { store })).toEqual({ kind: "fresh", result: { status: "done", invoiceId: "inv-1" } });
    expect(await withIdempotency("upload", A, KEY, run, { store })).toEqual({ kind: "replay", result: { status: "done", invoiceId: "inv-1" } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("answers in_progress for a repeat while the first is still running, and never runs twice", async () => {
    const { store } = memoryStore();
    let finish!: () => void;
    const first = withIdempotency("upload", A, KEY, () => new Promise<string>((resolve) => (finish = () => resolve("first"))), { store });
    await Promise.resolve();
    const second = vi.fn(async () => "second");
    expect(await withIdempotency("upload", A, KEY, second, { store })).toEqual({ kind: "in_progress" });
    finish();
    expect(await first).toEqual({ kind: "fresh", result: "first" });
    expect(second).not.toHaveBeenCalled();
  });

  it("forgets a key after 10 minutes", async () => {
    const { store, advance } = memoryStore();
    const run = vi.fn(async () => "answer");
    await withIdempotency("upload", A, KEY, run, { store });
    advance(IDEMPOTENCY_TTL_MS + 1);
    expect((await withIdempotency("upload", A, KEY, run, { store })).kind).toBe("fresh");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("never replays someone else's answer: keys are scoped to the person, organization and action", async () => {
    const { store } = memoryStore();
    await withIdempotency("upload", A, KEY, async () => "for A", { store });
    expect(await withIdempotency("upload", B, KEY, async () => "for B", { store })).toEqual({ kind: "fresh", result: "for B" });
    expect(await withIdempotency("upload", { userId: "u-a", orgId: "org-2" }, KEY, async () => "other org", { store })).toEqual({ kind: "fresh", result: "other org" });
    expect(await withIdempotency("extraction", A, KEY, async () => "reading", { store })).toEqual({ kind: "fresh", result: "reading" });
  });

  it("just runs without a key, with an invalid key, or without Redis", async () => {
    const { store, values } = memoryStore();
    for (const key of [null, "", "not-a-uuid", "../../etc"]) {
      expect((await withIdempotency("upload", A, key, async () => "ran", { store })).kind).toBe("fresh");
    }
    expect(values.size).toBe(0);
    expect(await withIdempotency("upload", A, KEY, async () => "ran", { store: null })).toEqual({ kind: "fresh", result: "ran" });
  });

  it("runs and reports when Redis fails before the claim (fail open)", async () => {
    const onUnavailable = vi.fn();
    expect(await withIdempotency("upload", A, KEY, async () => "ran", { store: broken, onUnavailable })).toEqual({ kind: "fresh", result: "ran" });
    expect(onUnavailable).toHaveBeenCalledWith("upload");
  });

  it("does not run again when the claim exists but reading it back fails", async () => {
    const { store } = memoryStore();
    await store.claim(`idem:upload:${A.orgId}:${A.userId}:${KEY}`, "pending", IDEMPOTENCY_TTL_MS);
    const run = vi.fn(async () => "ran");
    const flaky: LimitStore = { ...store, get: broken.get };
    expect(await withIdempotency("upload", A, KEY, run, { store: flaky })).toEqual({ kind: "in_progress" });
    expect(run).not.toHaveBeenCalled();
  });

  it("releases the key when the work throws, so a retry can run", async () => {
    const { store } = memoryStore();
    await expect(withIdempotency("upload", A, KEY, async () => Promise.reject(new Error("boom")), { store })).rejects.toThrow("boom");
    expect((await withIdempotency("upload", A, KEY, async () => "retry", { store })).kind).toBe("fresh");
  });

  it("treats a stored value of the wrong shape as in progress instead of replaying it", async () => {
    const { store } = memoryStore();
    await store.put(`idem:upload:${A.orgId}:${A.userId}:${KEY}`, JSON.stringify({ evil: true }), IDEMPOTENCY_TTL_MS);
    const isResult = (value: unknown): value is { status: string } => typeof value === "object" && value !== null && "status" in value;
    expect(await withIdempotency("upload", A, KEY, async () => ({ status: "done" }), { store, isResult })).toEqual({ kind: "in_progress" });
  });
});

describe("rateLimitMessage", () => {
  it("says who is limited and what to do, without numbers", () => {
    expect(rateLimitMessage("upload", { ok: false, reason: "rate_limited", scope: "user" })).toMatch(/You have started a lot of uploads.*Wait a minute/);
    expect(rateLimitMessage("extraction", { ok: false, reason: "rate_limited", scope: "org" })).toMatch(/Your organization has started a lot of readings/);
    expect(rateLimitMessage("upload", { ok: false, reason: "rate_limited", scope: "user" })).not.toMatch(/\d/);
  });
});
