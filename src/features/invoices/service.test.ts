import { describe, expect, it } from "vitest";
import { MAX_INVOICE_BYTES } from "./file";
import { uploadInvoice, type InvoiceRepo, type PendingResult } from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const INVOICE = "22222222-2222-4222-8222-222222222222";
const EXISTING = "33333333-3333-4333-8333-333333333333";
const PATH = `${ORG}/${INVOICE}`;

const pdf = (extra = 20) => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, ...new Array(extra).fill(1)]);

type Call = string;

/** A fake data layer that records the order of calls, so cleanup order can be asserted. */
function fakeRepo(overrides: Partial<InvoiceRepo> = {}) {
  const calls: Call[] = [];
  const repo: InvoiceRepo = {
    async createPending() {
      calls.push("createPending");
      return { ok: true, invoiceId: INVOICE, path: PATH };
    },
    async storeFile() {
      calls.push("storeFile");
      return { error: null };
    },
    async finish() {
      calls.push("finish");
      return { error: null };
    },
    async removeFile() {
      calls.push("removeFile");
      return { removed: true, error: null };
    },
    async abort() {
      calls.push("abort");
      return { error: null };
    },
    ...overrides,
  };
  return { repo, calls };
}

const rejects = (code: string, detail: string | null = null): PendingResult => ({ ok: false, code, detail });
const upload = (repo: InvoiceRepo, input: { orgId?: unknown; bytes?: Uint8Array; name?: unknown } = {}) =>
  uploadInvoice(
    { orgId: input.orgId ?? ORG, file: { bytes: input.bytes ?? pdf(), name: input.name ?? "march.pdf" } },
    { repo, sleep: async () => {} },
  );

describe("uploadInvoice: the happy path", () => {
  it("creates the pending row, stores the file at the returned path, finishes, and touches nothing else", async () => {
    const stored: unknown[] = [];
    const created: unknown[] = [];
    const { repo, calls } = fakeRepo({
      async createPending(input) {
        created.push(input);
        calls.push("createPending");
        return { ok: true, invoiceId: INVOICE, path: PATH };
      },
      async storeFile(path, bytes, contentType) {
        stored.push({ path, size: bytes.byteLength, contentType });
        calls.push("storeFile");
        return { error: null };
      },
    });
    const result = await upload(repo, { name: "  march.pdf  " });
    expect(result).toEqual({ ok: true, invoiceId: INVOICE });
    expect(calls).toEqual(["createPending", "storeFile", "finish"]);
    expect(stored).toEqual([{ path: PATH, size: 25, contentType: "application/pdf" }]);
    expect(created).toEqual([
      {
        orgId: ORG,
        fileName: "march.pdf",
        contentType: "application/pdf",
        sizeBytes: 25,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
  });
});

describe("uploadInvoice: bad input never reaches the data layer", () => {
  it.each([
    ["empty", new Uint8Array(0)],
    ["too_large", new Uint8Array(MAX_INVOICE_BYTES + 1)],
    ["unsupported_type", new TextEncoder().encode("MZ this is not a PDF")],
  ] as const)("%s", async (reason, bytes) => {
    const { repo, calls } = fakeRepo();
    expect(await upload(repo, { bytes })).toEqual({ ok: false, reason });
    expect(calls).toEqual([]);
  });

  it("rejects an organization id that is not a uuid", async () => {
    const { repo, calls } = fakeRepo();
    expect(await upload(repo, { orgId: "not-a-uuid" })).toEqual({ ok: false, reason: "invalid_input" });
    expect(calls).toEqual([]);
  });

  it("keeps a hostile name as display text only: it is cleaned and is never part of the path", async () => {
    const names: string[] = [];
    const { repo } = fakeRepo({
      async createPending(input) {
        names.push(input.fileName);
        return { ok: true, invoiceId: INVOICE, path: PATH };
      },
    });
    await upload(repo, { name: "../../etc/passwd\u202Egnp.exe\u0000" });
    expect(names).toEqual(["../../etc/passwdgnp.exe"]);
  });
});

describe("uploadInvoice: the database says no (nothing stored, nothing to clean up)", () => {
  it.each([
    ["forbidden", "forbidden"],
    ["not_authenticated", "forbidden"],
    ["too_many_pending", "too_many_pending"],
    ["invoice_limit", "invoice_limit"],
    ["storage_limit", "storage_limit"],
    ["invalid_file", "unavailable"],
    ["something_new", "unavailable"],
  ] as const)("%s becomes %s", async (code, reason) => {
    const { repo, calls } = fakeRepo({
      async createPending() {
        calls.push("createPending");
        return rejects(code);
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason });
    expect(calls).toEqual(["createPending"]);
  });

  it("points at the first invoice for a duplicate that is finished", async () => {
    const { repo } = fakeRepo({ createPending: async () => rejects("duplicate_invoice", EXISTING) });
    expect(await upload(repo)).toEqual({ ok: false, reason: "duplicate", invoiceId: EXISTING });
  });

  it("says 'in progress', with no link, for a duplicate that is still uploading", async () => {
    for (const detail of [null, ""]) {
      const { repo } = fakeRepo({ createPending: async () => rejects("duplicate_invoice", detail) });
      expect(await upload(repo)).toEqual({ ok: false, reason: "duplicate_in_progress" });
    }
  });

  it("does not trust a duplicate detail that is not a uuid", async () => {
    const { repo } = fakeRepo({ createPending: async () => rejects("duplicate_invoice", "<script>") });
    expect(await upload(repo)).toEqual({ ok: false, reason: "duplicate_in_progress" });
  });
});

describe("uploadInvoice: a failure part-way removes the file first, then aborts, and shows nothing", () => {
  it("storage refuses the file", async () => {
    const { repo, calls } = fakeRepo({
      async storeFile() {
        calls.push("storeFile");
        return { error: { message: "boom" } };
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual(["createPending", "storeFile", "removeFile", "abort"]);
  });

  it.each(["upload_missing", "size_mismatch", "type_mismatch", "weird"])("finish says %s", async (code) => {
    const { repo, calls } = fakeRepo({
      async finish() {
        calls.push("finish");
        return { error: { message: code } };
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual(["createPending", "storeFile", "finish", "removeFile", "abort"]);
  });

  it("finish says the pending row is gone (a slow upload that was released): try again", async () => {
    const { repo } = fakeRepo({ finish: async () => ({ error: { message: "not_found" } }) });
    expect(await upload(repo)).toEqual({ ok: false, reason: "try_again" });
  });

  it("finish says the member was removed from the organization", async () => {
    const { repo, calls } = fakeRepo({
      async finish() {
        calls.push("finish");
        return { error: { message: "forbidden" } };
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "forbidden" });
    expect(calls.slice(-2)).toEqual(["removeFile", "abort"]);
  });

  it("retries a failed file removal once, then still aborts when it works", async () => {
    let attempts = 0;
    const { repo, calls } = fakeRepo({
      async finish() {
        return { error: { message: "size_mismatch" } };
      },
      async removeFile() {
        attempts += 1;
        calls.push("removeFile");
        return attempts === 1 ? { removed: false, error: { message: "network" } } : { removed: true, error: null };
      },
    });
    await upload(repo);
    expect(calls).toEqual(["createPending", "storeFile", "removeFile", "removeFile", "abort"]);
  });

  it("pauses before the retry", async () => {
    const pauses: number[] = [];
    const { repo } = fakeRepo({
      finish: async () => ({ error: { message: "size_mismatch" } }),
      removeFile: async () => ({ removed: false, error: { message: "network" } }),
    });
    await uploadInvoice({ orgId: ORG, file: { bytes: pdf(), name: "a.pdf" } }, { repo, sleep: async (ms) => void pauses.push(ms) });
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toBeGreaterThan(0);
  });

  it("does not abort while the file could not be removed (the database would refuse, and the row must keep counting)", async () => {
    const { repo, calls } = fakeRepo({
      async finish() {
        return { error: { message: "size_mismatch" } };
      },
      async removeFile() {
        calls.push("removeFile");
        return { removed: false, error: { message: "network" } };
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual(["createPending", "storeFile", "removeFile", "removeFile"]);
  });

  it("still aborts when there was no file to remove", async () => {
    const { repo, calls } = fakeRepo({
      async storeFile() {
        calls.push("storeFile");
        return { error: { message: "refused" } };
      },
      async removeFile() {
        calls.push("removeFile");
        return { removed: false, error: null };
      },
    });
    await upload(repo);
    expect(calls).toEqual(["createPending", "storeFile", "removeFile", "abort"]);
  });

  it("never throws: an exception from the data layer becomes 'unavailable' and still cleans up", async () => {
    const { repo, calls } = fakeRepo({
      async storeFile() {
        throw new Error("socket closed");
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual(["createPending", "removeFile", "abort"]);
  });
  // Issue #20: every call into the data layer can throw, and none of them escapes.
  const boom = () => {
    throw new Error("socket closed");
  };

  it("never throws when creating the pending row throws, and stores nothing", async () => {
    const { repo, calls } = fakeRepo({ createPending: boom });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual([]);
  });

  it("never throws when finishing throws, and removes the file and the row", async () => {
    const { repo, calls } = fakeRepo({
      async finish() {
        calls.push("finish");
        return boom();
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual(["createPending", "storeFile", "finish", "removeFile", "abort"]);
  });

  it("never throws when the cleanup itself throws: the row is left (it keeps counting) rather than the file orphaned", async () => {
    const { repo, calls } = fakeRepo({
      async storeFile() {
        calls.push("storeFile");
        return { error: { message: "refused" } };
      },
      async removeFile() {
        calls.push("removeFile");
        return boom();
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual(["createPending", "storeFile", "removeFile"]);
  });

  it("never throws when dropping the row throws after the file is removed", async () => {
    const { repo, calls } = fakeRepo({
      async storeFile() {
        calls.push("storeFile");
        return boom();
      },
      async abort() {
        calls.push("abort");
        return boom();
      },
    });
    expect(await upload(repo)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toEqual(["createPending", "storeFile", "removeFile", "abort"]);
  });
});
