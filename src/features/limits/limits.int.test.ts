import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createInvoiceQueryRepo, createInvoiceRepo } from "@/features/invoices/repo";
import { listInvoices, uploadInvoice } from "@/features/invoices/service";
import { createOrgFixture, type OrgFixture } from "@/test/fixtures";
import { LIMITS } from "./policy";
import { checkLimits, withIdempotency } from "./service";
import { createRedisLimitStore, redisConnector } from "./store";

// Spec 008 T2: the limits against a real Redis (`REDIS_URL`, a local `redis:7-alpine` here and in CI) and the real
// upload service on the local Supabase stack.

const url = process.env.REDIS_URL ?? "";
const connect = redisConnector(url || "redis://127.0.0.1:6379");
const store = createRedisLimitStore(connect);
const fresh = () => ({ userId: randomUUID(), orgId: randomUUID() });

function pdf(size = 500): Uint8Array {
  const bytes = new Uint8Array(randomBytes(size));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
  return bytes;
}

let f: OrgFixture;

beforeAll(async () => {
  if (!url) throw new Error("Set REDIS_URL (for example redis://127.0.0.1:6379) to run the limits tests.");
  f = await createOrgFixture("limits");
});

afterAll(async () => {
  (await connect()).destroy();
});

describe("request limits on a real Redis", () => {
  it("allows a person's 10th upload in a minute and refuses the 11th", async () => {
    const who = fresh();
    for (let i = 0; i < LIMITS.upload.user.max; i++) expect((await checkLimits("upload", who, { store })).ok).toBe(true);
    expect(await checkLimits("upload", who, { store })).toEqual({ ok: false, reason: "rate_limited", scope: "user" });
  });

  it("refuses an organization's 21st extraction start in a minute across several people", async () => {
    const orgId = randomUUID();
    const people = Array.from({ length: 5 }, () => randomUUID());
    const results = [];
    for (let i = 0; i < 21; i++) results.push(await checkLimits("extraction", { userId: people[i % 5], orgId }, { store }));
    expect(results.filter((r) => r.ok)).toHaveLength(LIMITS.extraction.org.max);
    expect(results.at(-1)).toEqual({ ok: false, reason: "rate_limited", scope: "org" });
  });

  it("counts requests that arrive at the same moment correctly", async () => {
    const who = fresh();
    const results = await Promise.all(Array.from({ length: 15 }, () => checkLimits("upload", who, { store })));
    expect(results.filter((r) => r.ok)).toHaveLength(LIMITS.upload.user.max);
  });
});

describe("idempotency keys on a real Redis", () => {
  it("runs a submission once even when the same key arrives twice at once", async () => {
    const who = fresh();
    const key = randomUUID();
    let runs = 0;
    const run = async () => {
      runs++;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { status: "done", n: runs };
    };
    const [a, b] = await Promise.all([withIdempotency("upload", who, key, run, { store }), withIdempotency("upload", who, key, run, { store })]);
    expect(runs).toBe(1);
    expect([a.kind, b.kind].sort()).toEqual(["fresh", "in_progress"]);
    expect(await withIdempotency("upload", who, key, run, { store })).toEqual({ kind: "replay", result: { status: "done", n: 1 } });
  });

  it("a repeated upload with the same key creates no second invoice and gets the first answer", async () => {
    const bytes = pdf();
    const key = randomUUID();
    const who = { userId: f.member.userId, orgId: f.orgId };
    const upload = () =>
      uploadInvoice({ orgId: f.orgId, file: { bytes, name: "once.pdf" } }, { repo: createInvoiceRepo(f.member.client) });
    const first = await withIdempotency("upload", who, key, upload, { store });
    const repeat = await withIdempotency("upload", who, key, upload, { store });
    expect(first.kind).toBe("fresh");
    expect(repeat).toEqual({ kind: "replay", result: first.kind === "fresh" ? first.result : null });
    if (first.kind !== "fresh" || !first.result.ok) throw new Error("the first upload should have worked");

    // Without the key, the same bytes are a duplicate (the database rule): the repeat did not reach the database.
    const page = await listInvoices({ orgId: f.orgId, page: 1 }, { repo: createInvoiceQueryRepo(f.member.client) });
    expect(page.rows.filter((invoice) => invoice.fileName === "once.pdf")).toHaveLength(1);
  });
});

describe("when Redis is unreachable", () => {
  it("lets requests through quickly and reports it, and keys are not remembered", async () => {
    const down = createRedisLimitStore(redisConnector("redis://127.0.0.1:1"));
    const onUnavailable = vi.fn();
    const started = Date.now();
    expect(await checkLimits("upload", fresh(), { store: down, onUnavailable })).toEqual({ ok: true });
    expect(await withIdempotency("extraction", fresh(), randomUUID(), async () => "ran", { store: down, onUnavailable })).toEqual({
      kind: "fresh",
      result: "ran",
    });
    expect(onUnavailable).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeLessThan(2_000);

    // After that failure Redis is not tried again for a while: further requests go ahead at once.
    const again = Date.now();
    for (let i = 0; i < 5; i++) expect((await checkLimits("upload", fresh(), { store: down })).ok).toBe(true);
    expect(Date.now() - again).toBeLessThan(100);
  });
});
