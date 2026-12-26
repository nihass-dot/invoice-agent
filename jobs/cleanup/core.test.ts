import { describe, expect, it } from "vitest";
import { formatReport, graceProblem, runCleanup, type Candidate, type CleanupRepo } from "./core.ts";
import { readCleanupEnv } from "./env.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const INV = "22222222-2222-4222-8222-222222222222";
const path = (id: string) => `${ORG}/${id}`;

function fakeRepo(candidates: Candidate[], overrides: Partial<CleanupRepo> = {}) {
  const calls: string[] = [];
  const repo: CleanupRepo = {
    async candidates() {
      calls.push("candidates");
      return candidates;
    },
    async removeFile(name) {
      calls.push(`remove ${name}`);
      return true;
    },
    async releaseUpload(id) {
      calls.push(`release ${id}`);
      return true;
    },
    ...overrides,
  };
  return { repo, calls };
}

const stale = (objectName: string | null): Candidate => ({ kind: "stale_upload", orgId: ORG, invoiceId: INV, objectName });
const orphan: Candidate = { kind: "orphan_file", orgId: ORG, invoiceId: "33333333-3333-4333-8333-333333333333", objectName: path("33333333-3333-4333-8333-333333333333") };
const goneOrg: Candidate = { kind: "org_deleted_file", orgId: "44444444-4444-4444-8444-444444444444", invoiceId: null, objectName: "44444444-4444-4444-8444-444444444444/x" };

describe("runCleanup", () => {
  it("removes a stale upload's file before releasing its row", async () => {
    const { repo, calls } = fakeRepo([stale(path(INV))]);
    const report = await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(calls).toEqual(["candidates", `remove ${path(INV)}`, `release ${INV}`]);
    expect(report.ok).toBe(true);
    expect(report.counts).toEqual({ would_remove: 0, removed: 2, kept: 0, failed: 0 });
  });

  it("releases a stale upload with no stored file directly", async () => {
    const { repo, calls } = fakeRepo([stale(null)]);
    await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(calls).toEqual(["candidates", `release ${INV}`]);
  });

  it("removes orphaned and deleted organizations' files before handling stale uploads", async () => {
    const { repo, calls } = fakeRepo([stale(null), orphan, goneOrg]);
    await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(calls).toEqual(["candidates", `remove ${goneOrg.objectName}`, `remove ${orphan.objectName}`, `release ${INV}`]);
  });

  it("changes nothing in a dry run, and says what it would remove", async () => {
    const { repo, calls } = fakeRepo([stale(path(INV)), orphan]);
    const report = await runCleanup(repo, { apply: false, graceHours: 24 });
    expect(calls).toEqual(["candidates"]);
    expect(report.lines.map((line) => [line.action, line.outcome])).toEqual([
      ["remove_file", "would_remove"],
      ["remove_file", "would_remove"],
      ["release_row", "would_remove"],
    ]);
    expect(report.ok).toBe(true);
  });

  it("keeps the row when its file cannot be removed, and fails the run", async () => {
    const { repo, calls } = fakeRepo([stale(path(INV))], {
      async removeFile() {
        throw new Error("storage down");
      },
    });
    const report = await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(calls).toEqual(["candidates"]);
    expect(report.lines.map((line) => line.outcome)).toEqual(["failed", "kept"]);
    expect(report.ok).toBe(false);
  });

  it("keeps the row when storage had nothing to remove, without failing", async () => {
    const { repo, calls } = fakeRepo([stale(path(INV))], { removeFile: async () => false });
    const report = await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(calls).toEqual(["candidates"]);
    expect(report.lines.map((line) => line.outcome)).toEqual(["kept", "kept"]);
    expect(report.ok).toBe(true);
  });

  it("reports a row the database would not release (finished meanwhile) as kept", async () => {
    const { repo } = fakeRepo([stale(null)], { releaseUpload: async () => false });
    const report = await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(report.lines[0].outcome).toBe("kept");
    expect(report.ok).toBe(true);
  });

  it("goes on after a failed step and reports it", async () => {
    const { repo, calls } = fakeRepo([orphan, stale(null)], {
      async releaseUpload() {
        throw new Error("db down");
      },
    });
    const report = await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(calls).toContain(`remove ${orphan.objectName}`);
    expect(report.counts).toMatchObject({ removed: 1, failed: 1 });
    expect(report.ok).toBe(false);
  });

  it("never throws when the candidates cannot be read", async () => {
    const { repo } = fakeRepo([], {
      async candidates() {
        throw new Error("connection refused");
      },
    });
    const report = await runCleanup(repo, { apply: true, graceHours: 24 });
    expect(report).toMatchObject({ ok: false, error: "candidates_failed", lines: [] });
  });

  it("passes the grace period to the database", async () => {
    const seen: number[] = [];
    const { repo } = fakeRepo([stale(null)], {
      async candidates(hours) {
        seen.push(hours);
        return [stale(null)];
      },
      async releaseUpload(_id, hours) {
        seen.push(hours);
        return true;
      },
    });
    await runCleanup(repo, { apply: true, graceHours: 48 });
    expect(seen).toEqual([48, 48]);
  });
});

describe("graceProblem", () => {
  it("allows 24 hours anywhere and no grace period only against a local stack", () => {
    expect(graceProblem(24, "https://abc.supabase.co")).toBeNull();
    expect(graceProblem(1, "https://abc.supabase.co")).toBeNull();
    expect(graceProblem(0, "http://127.0.0.1:54321")).toBeNull();
    expect(graceProblem(0, "http://localhost:54321")).toBeNull();
    expect(graceProblem(0.5, "https://abc.supabase.co")).toMatch(/only against a local stack/);
    expect(graceProblem(-1, "http://127.0.0.1:54321")).toMatch(/zero or more/);
    expect(graceProblem(Number.NaN, "http://127.0.0.1:54321")).toMatch(/zero or more/);
    expect(graceProblem(24, "not a url")).toMatch(/not a URL/);
  });
});

describe("formatReport", () => {
  it("prints ids, object names and counts, and nothing else", async () => {
    const { repo } = fakeRepo([stale(path(INV))]);
    const text = formatReport(await runCleanup(repo, { apply: false, graceHours: 24 })).join("\n");
    expect(text).toContain("dry run");
    expect(text).toContain(`would_remove\tstale_upload\tremove_file\torg=${ORG}\t${path(INV)}`);
    expect(text).toContain("summary: would_remove=2 removed=0 kept=0 failed=0");
    expect(text).not.toMatch(/token|key|https?:/i);
  });
});

describe("formatReport with a hostile object name", () => {
  it("keeps every step on one line", async () => {
    const forged: Candidate = { kind: "orphan_file", orgId: null, invoiceId: null, objectName: "x\nremoved\tstale_upload\u2028fake" };
    const { repo } = fakeRepo([forged]);
    const lines = formatReport(await runCleanup(repo, { apply: false, graceHours: 24 }));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe("would_remove\torphan_file\tremove_file\torg=-\tx?removed?stale_upload?fake");
  });
});

describe("readCleanupEnv", () => {
  it("names missing settings without echoing any value", () => {
    const result = readCleanupEnv({ SUPABASE_URL: "nope", SUPABASE_SERVICE_ROLE_KEY: "" });
    expect(result).toEqual({ ok: false, missing: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] });
  });

  it("accepts a URL and a key", () => {
    expect(readCleanupEnv({ SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "k" }).ok).toBe(true);
  });
});
