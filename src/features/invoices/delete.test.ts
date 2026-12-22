import { describe, expect, it } from "vitest";
import { deleteInvoice, type InvoiceDeleteRepo, type InvoiceDetail } from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

const detail: InvoiceDetail = {
  id: ID,
  orgId: ORG,
  fileName: "a.pdf",
  contentType: "application/pdf",
  sizeBytes: 10,
  sha256: "0".repeat(64),
  uploaderEmail: null,
  uploadedAt: "2026-03-01T10:00:00Z",
  status: "uploaded",
};

/** A fake data layer recording the order of calls (the row must go first, then the file). */
function fakeRepo(overrides: Partial<InvoiceDeleteRepo> = {}) {
  const calls: string[] = [];
  const repo: InvoiceDeleteRepo = {
    async find() {
      calls.push("find");
      return detail;
    },
    async deleteRow() {
      calls.push("deleteRow");
      return { error: null };
    },
    async removeFile(path) {
      calls.push(`removeFile:${path}`);
      return { removed: true, error: null };
    },
    async fileExists() {
      calls.push("fileExists");
      return false;
    },
    ...overrides,
  };
  return { repo, calls };
}

const run = (repo: InvoiceDeleteRepo, role: "owner" | "admin" | "approver" | "member" = "admin", input = { orgId: ORG, invoiceId: ID }) =>
  deleteInvoice(input, { role }, { repo, sleep: async () => {} });

describe("deleteInvoice", () => {
  it.each(["owner", "admin"] as const)("lets an %s delete: the row first, then the file", async (role) => {
    const { repo, calls } = fakeRepo();
    expect(await run(repo, role)).toEqual({ ok: true, invoiceId: ID, fileRemoved: true });
    expect(calls).toEqual(["find", "deleteRow", `removeFile:${ORG}/${ID}`]);
  });

  it.each(["approver", "member"] as const)("refuses a %s before touching anything", async (role) => {
    const { repo, calls } = fakeRepo();
    expect(await run(repo, role)).toEqual({ ok: false, reason: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("refuses bad ids without touching anything", async () => {
    for (const input of [
      { orgId: "nope", invoiceId: ID },
      { orgId: ORG, invoiceId: "../../x" },
    ]) {
      const { repo, calls } = fakeRepo();
      expect(await run(repo, "admin", input)).toEqual({ ok: false, reason: "invalid_input" });
      expect(calls).toEqual([]);
    }
  });

  it("answers not_found, and deletes nothing, for an invoice that is not visible or belongs to another organization", async () => {
    for (const found of [null, { ...detail, orgId: "99999999-9999-4999-8999-999999999999" }]) {
      const { repo, calls } = fakeRepo({ find: async () => found });
      expect(await run(repo)).toEqual({ ok: false, reason: "not_found" });
      expect(calls).toEqual([]);
    }
  });

  it.each([
    ["not_found", "not_found"],
    ["forbidden", "forbidden"],
    ["not_deletable", "not_deletable"],
    ["something_else", "unavailable"],
  ] as const)("maps the database's %s to %s and removes no file", async (code, reason) => {
    const { repo, calls } = fakeRepo({
      async deleteRow() {
        calls.push("deleteRow");
        return { error: { message: code } };
      },
    });
    expect(await run(repo)).toEqual({ ok: false, reason });
    expect(calls).toEqual(["find", "deleteRow"]);
  });

  it("retries a failed file removal once, then reports the invoice as deleted with its file left behind", async () => {
    let attempts = 0;
    const { repo } = fakeRepo({
      async removeFile() {
        attempts += 1;
        return { removed: false, error: { message: "network" } };
      },
    });
    expect(await run(repo)).toEqual({ ok: true, invoiceId: ID, fileRemoved: false });
    expect(attempts).toBe(2);
  });

  it("says the file is gone only after checking, when the removal reported nothing removed", async () => {
    const gone = fakeRepo({ removeFile: async () => ({ removed: false, error: null }), fileExists: async () => false });
    expect(await run(gone.repo)).toEqual({ ok: true, invoiceId: ID, fileRemoved: true });
    // An empty answer also means "refused by row security": the file is still there, so do not claim otherwise.
    for (const exists of [true, null]) {
      const kept = fakeRepo({ removeFile: async () => ({ removed: false, error: null }), fileExists: async () => exists });
      expect(await run(kept.repo)).toEqual({ ok: true, invoiceId: ID, fileRemoved: false });
    }
  });

  it("does not look when the removal succeeded", async () => {
    const { repo, calls } = fakeRepo();
    await run(repo);
    expect(calls).not.toContain("fileExists");
  });

  it("never throws", async () => {
    const { repo } = fakeRepo({
      async deleteRow() {
        throw new Error("db down");
      },
    });
    expect(await run(repo)).toEqual({ ok: false, reason: "unavailable" });
    const second = fakeRepo({
      async removeFile() {
        throw new Error("storage down");
      },
    });
    expect(await run(second.repo)).toEqual({ ok: true, invoiceId: ID, fileRemoved: false });
  });
});
