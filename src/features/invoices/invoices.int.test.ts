import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createMemberRepo } from "@/features/members/repo";
import { withoutApproval } from "@/test/database";
import { createOrgFixture, type OrgFixture } from "@/test/fixtures";
import type { TestUser } from "@/test/integration";
import { MAX_INVOICE_BYTES, sha256Hex } from "./file";
import { createInvoiceRepo } from "./repo";
import { uploadInvoice, type InvoiceRepo } from "./service";

// Spec 002 T3: the upload service and repo against the real local Supabase (database functions, Row Level
// Security, the real Storage API), with a signed-in user per role. Run `npm run db:start` first.

let f: OrgFixture;
beforeAll(async () => {
  f = await createOrgFixture("invoice-upload");
});

/** A PDF-looking file with unique content, so its hash is never a duplicate. */
function pdf(size = 600): Uint8Array {
  const bytes = new Uint8Array(randomBytes(size));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
}

const repoFor = (user: TestUser) => createInvoiceRepo(user.client);
const upload = (user: TestUser, orgId: string, bytes: Uint8Array, name: unknown = "march.pdf", repo?: InvoiceRepo) =>
  uploadInvoice({ orgId, file: { bytes, name } }, { repo: repo ?? repoFor(user) });

/** A real repo with some calls replaced, to simulate a failure at one step. */
function failing(user: TestUser, overrides: Partial<InvoiceRepo>): InvoiceRepo {
  return { ...repoFor(user), ...overrides };
}

const visible = async (user: TestUser, orgId: string) =>
  (await user.client.from("invoices").select("id, content_sha256").eq("org_id", orgId)).data ?? [];

async function expectOk(result: Awaited<ReturnType<typeof upload>>) {
  expect(result.ok).toBe(true);
  return result.ok ? result.invoiceId : "";
}

describe("a successful upload", () => {
  it("starts one approval, which waits while nothing carries it to the workflow engine (spec 004 rule 1)", async () => {
    const id = await expectOk(await upload(f.member, f.orgId, pdf()));
    const { data } = await f.approver.client.from("approval_runs").select("status, n").eq("invoice_id", id);
    expect(data).toEqual([{ status: "pending_start", n: 1 }]);
    // Nobody but the workflow reads it now: the database refuses a reading by a member.
    expect((await f.member.client.rpc("start_extraction", { invoice: id })).error?.message).toBe("not_found");
    expect((await f.owner.client.rpc("delete_invoice", { invoice: id })).error?.message).toBe("not_deletable");
  });

  it("returns the same bytes, with the recorded name, size, type and uploader, to every member", async () => {
    const bytes = pdf(1500);
    const id = await expectOk(await upload(f.member, f.orgId, bytes, "  March 2026.pdf "));

    const { data } = await f.approver.client.from("invoices").select("*").eq("id", id).single();
    expect(data).toMatchObject({
      org_id: f.orgId,
      uploaded_by: f.member.userId,
      file_name: "March 2026.pdf",
      content_type: "application/pdf",
      size_bytes: 1500,
      content_sha256: sha256Hex(bytes),
      status: "processing",
    });

    for (const reader of [f.owner, f.admin, f.approver, f.member]) {
      const downloaded = await reader.client.storage.from("invoices").download(`${f.orgId}/${id}`);
      expect(downloaded.error).toBeNull();
      expect(sha256Hex(new Uint8Array(await downloaded.data!.arrayBuffer()))).toBe(sha256Hex(bytes));
    }
  });

  it.each([
    ["PNG", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "image/png"],
    ["JPEG", [0xff, 0xd8, 0xff, 0xe0], "image/jpeg"],
  ])("accepts a %s, deciding the type from the content, not the name", async (_label, header, type) => {
    const bytes = new Uint8Array(randomBytes(300));
    bytes.set(header);
    const id = await expectOk(await upload(f.admin, f.orgId, bytes, "scan.txt"));
    const { data } = await f.admin.client.from("invoices").select("content_type, file_name").eq("id", id).single();
    expect(data).toEqual({ content_type: type, file_name: "scan.txt" });
  });

  it("accepts a file of exactly 4 MiB", async () => {
    await expectOk(await upload(f.owner, f.orgId, pdf(MAX_INVOICE_BYTES)));
  });
});

describe("files that are refused leave nothing behind", () => {
  it.each([
    ["an empty file", new Uint8Array(0), "empty"],
    ["a file over 4 MiB", pdf(MAX_INVOICE_BYTES + 1), "too_large"],
    ["a text file renamed to .pdf", new TextEncoder().encode("MZ definitely not a pdf, honest"), "unsupported_type"],
  ] as const)("%s", async (_label, bytes, reason) => {
    const before = (await visible(f.member, f.orgId)).length;
    const result = await upload(f.member, f.orgId, bytes, "invoice.pdf");
    expect(result).toEqual({ ok: false, reason });
    expect(await visible(f.member, f.orgId)).toHaveLength(before);
  });
});

describe("duplicates", () => {
  it("refuses the same content in the same organization and points at the first invoice", async () => {
    const bytes = pdf();
    const first = await expectOk(await upload(f.member, f.orgId, bytes, "first.pdf"));
    const again = await upload(f.admin, f.orgId, bytes, "renamed.pdf");
    expect(again).toEqual({ ok: false, reason: "duplicate", invoiceId: first });
    expect((await visible(f.admin, f.orgId)).filter((r) => r.content_sha256 === sha256Hex(bytes))).toHaveLength(1);
  });

  it("is not a duplicate in another organization, which learns nothing about the first", async () => {
    const bytes = pdf();
    await expectOk(await upload(f.member, f.orgId, bytes));
    // The stranger cannot upload into this organization at all, and uploading to their own is not a duplicate.
    expect(await upload(f.stranger, f.orgId, bytes)).toEqual({ ok: false, reason: "forbidden" });
    await expectOk(await upload(f.stranger, f.strangerOrgId, bytes));
  });

  it("says 'in progress', with no link, while the first copy is still uploading", async () => {
    const bytes = pdf();
    // Record what the second attempt saw and assert after the upload returns: the service catches exceptions from
    // the repo, so an assertion thrown inside the override would be swallowed and the test would still pass.
    let second: Awaited<ReturnType<typeof upload>> | undefined;
    const slow = failing(f.member, {
      async storeFile() {
        // While the first upload is between "row created" and "file stored", the same file arrives again.
        second = await upload(f.admin, f.orgId, bytes);
        return { error: { message: "stop here" } };
      },
    });
    expect(await upload(f.member, f.orgId, bytes, "x.pdf", slow)).toEqual({ ok: false, reason: "unavailable" });
    expect(second).toEqual({ ok: false, reason: "duplicate_in_progress" });
    // The first attempt cleaned up, so the file can be uploaded properly afterwards.
    await expectOk(await upload(f.member, f.orgId, bytes));
  });
});

describe("a failure part-way shows nothing and can be retried", () => {
  it("when storage refuses the file", async () => {
    const bytes = pdf();
    const broken = failing(f.member, { storeFile: async () => ({ error: { message: "storage down" } }) });
    expect(await upload(f.member, f.orgId, bytes, "x.pdf", broken)).toEqual({ ok: false, reason: "unavailable" });
    // Pending rows are invisible to everyone, so the proof that none leaked is that another member can upload it.
    await expectOk(await upload(f.admin, f.orgId, bytes));
  });

  it("when the file is stored but finishing fails: the file is removed and the row is dropped", async () => {
    const bytes = pdf();
    let storedPath = "";
    const broken = failing(f.member, {
      async storeFile(path, data, type) {
        storedPath = path;
        return repoFor(f.member).storeFile(path, data, type);
      },
      finish: async () => ({ error: { message: "connection lost" } }),
    });
    expect(await upload(f.member, f.orgId, bytes, "x.pdf", broken)).toEqual({ ok: false, reason: "unavailable" });

    expect(storedPath).not.toBe("");
    expect((await f.owner.client.storage.from("invoices").download(storedPath)).error).not.toBeNull();
    await expectOk(await upload(f.admin, f.orgId, bytes)); // a leaked pending row would answer "in progress"
  });

  // Issue #20: the real database's answer when finishing finds no pending row for this person.
  it("when finishing finds no pending row: try again, and the stored file and the row are cleaned up", async () => {
    const bytes = pdf();
    let storedPath = "";
    const real = repoFor(f.member);
    const gone = failing(f.member, {
      async storeFile(path, data, type) {
        storedPath = path;
        return real.storeFile(path, data, type);
      },
      // The real finish_invoice_upload, for a pending row that does not exist: it answers not_found.
      finish: () => real.finish(randomUUID()),
    });
    expect(await upload(f.member, f.orgId, bytes, "x.pdf", gone)).toEqual({ ok: false, reason: "try_again" });

    expect(storedPath).not.toBe("");
    expect((await f.owner.client.storage.from("invoices").download(storedPath)).error).not.toBeNull();
    await expectOk(await upload(f.admin, f.orgId, bytes)); // the real pending row was dropped too
  });

  it("when the stored file is not the size that was announced", async () => {
    const bytes = pdf(700);
    const lying = failing(f.member, {
      createPending: (input) => repoFor(f.member).createPending({ ...input, sizeBytes: 650 }),
    });
    expect(await upload(f.member, f.orgId, bytes, "x.pdf", lying)).toEqual({ ok: false, reason: "unavailable" });
    await expectOk(await upload(f.admin, f.orgId, bytes));
  });
});

describe("who can upload", () => {
  it("lets every role upload", async () => {
    for (const user of [f.owner, f.admin, f.approver, f.member]) {
      await expectOk(await upload(user, f.orgId, pdf()));
    }
  });

  it("refuses a person who is not in the organization, and an unknown organization", async () => {
    expect(await upload(f.stranger, f.orgId, pdf())).toEqual({ ok: false, reason: "forbidden" });
    expect(await upload(f.member, "00000000-0000-4000-8000-000000000000", pdf())).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });

  it("refuses a person who was removed from the organization, and one removed while uploading", async () => {
    const g = await createOrgFixture("invoice-removed");
    const removeMember = async (user: TestUser) => {
      const removed = await createMemberRepo(g.owner.client).remove(g.orgId, user.userId);
      expect(removed).toEqual({ removed: true, error: null });
    };

    // Removed before: refused.
    await removeMember(g.approver);
    expect(await upload(g.approver, g.orgId, pdf())).toEqual({ ok: false, reason: "forbidden" });

    // Removed while the upload is running (after the pending row exists): the upload fails, nothing is listed.
    const bytes = pdf();
    const aborts: Awaited<ReturnType<InvoiceRepo["abort"]>>[] = [];
    const real = repoFor(g.member);
    const raced = failing(g.member, {
      async createPending(input) {
        const pending = await real.createPending(input);
        await removeMember(g.member);
        return pending;
      },
      async abort(id) {
        const aborted = await real.abort(id);
        aborts.push(aborted);
        return aborted;
      },
    });
    const result = await upload(g.member, g.orgId, bytes, "x.pdf", raced);
    expect(result.ok).toBe(false);
    expect(aborts).toEqual([{ error: null }]);
    // The pending row is invisible, so prove it is gone: an owner can upload the very same file.
    await expectOk(await upload(g.owner, g.orgId, bytes));
  });
});

describe("organization limits", () => {
  it("refuses the 201st invoice, with nothing stored, and accepts one again after a delete", { timeout: 180_000 }, async () => {
    const g = await createOrgFixture("invoice-limit");
    const tiny = (n: number) => {
      const bytes = pdf(40);
      new DataView(bytes.buffer).setUint32(20, n);
      return bytes;
    };
    const users = [g.owner, g.admin, g.approver, g.member];
    const ids: string[] = [];
    for (let start = 0; start < 200; start += 8) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(8, 200 - start) }, (_, i) =>
          upload(users[(start + i) % users.length], g.orgId, tiny(start + i)),
        ),
      );
      for (const result of batch) ids.push(await expectOk(result));
    }
    expect(await visible(g.owner, g.orgId)).toHaveLength(200);

    const extra = pdf(40);
    expect(await upload(g.member, g.orgId, extra)).toEqual({ ok: false, reason: "invoice_limit" });
    expect(await visible(g.owner, g.orgId)).toHaveLength(200);

    // An admin deletes one that has no approval (row first, then the file); the next upload works.
    await withoutApproval(ids[0]);
    expect((await g.admin.client.rpc("delete_invoice", { invoice: ids[0] })).error).toBeNull();
    await g.admin.client.storage.from("invoices").remove([`${g.orgId}/${ids[0]}`]);
    await expectOk(await upload(g.member, g.orgId, extra));
  });
});
