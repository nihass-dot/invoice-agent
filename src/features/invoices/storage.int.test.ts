import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { withoutApproval } from "@/test/database";
import { createOrgFixture, type OrgFixture } from "@/test/fixtures";
import type { TestUser } from "@/test/integration";
import { sha256Hex } from "./file";

// Spec 002 T1, against the REAL Storage API: the database functions and storage policies depend on
// what the Storage service records (object size and mimetype) and on what it allows, which the
// pgTAP tests can only imitate. These tests pin that contract. Run `npm run db:start` first.

let f: OrgFixture;
beforeAll(async () => {
  f = await createOrgFixture("invoice-storage");
});

/** A small valid-looking PDF with unique content, so its hash is never a duplicate. */
function pdf(size = 600): Uint8Array {
  const bytes = new Uint8Array(randomBytes(size));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
}

async function startUpload(user: TestUser, bytes: Uint8Array, name = "scan.pdf", type = "application/pdf") {
  const { data, error } = await user.client.rpc("create_invoice", {
    org: f.orgId,
    invoice_file_name: name,
    invoice_content_type: type,
    invoice_size_bytes: bytes.byteLength,
    invoice_sha256: sha256Hex(bytes),
  });
  if (error) throw new Error(`create_invoice failed: ${error.message}`);
  const row = data[0];
  return { id: row.invoice_id, path: row.storage_path };
}

const store = (user: TestUser, path: string, bytes: Uint8Array, contentType = "application/pdf", upsert = false) =>
  user.client.storage.from("invoices").upload(path, bytes, { contentType, upsert });

describe("a complete upload, through the real Storage API", () => {
  it("creates the row, stores the file, finishes, and every member can read the same bytes", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    expect(path).toBe(`${f.orgId}/${id}`);

    const stored = await store(f.member, path, bytes);
    expect(stored.error).toBeNull();

    const finished = await f.member.client.rpc("finish_invoice_upload", { invoice: id });
    expect(finished.error).toBeNull();

    const listed = await f.approver.client.from("invoices").select("id, file_name, status, size_bytes").eq("id", id);
    expect(listed.data).toEqual([{ id, file_name: "scan.pdf", status: "processing", size_bytes: bytes.byteLength }]);

    for (const reader of [f.owner, f.admin, f.approver, f.member]) {
      const downloaded = await reader.client.storage.from("invoices").download(path);
      expect(downloaded.error).toBeNull();
      const copy = new Uint8Array(await downloaded.data!.arrayBuffer());
      expect(sha256Hex(copy)).toBe(sha256Hex(bytes));
    }
  });

  it("keeps the file private: a member of another organization cannot download it", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes);
    await f.member.client.rpc("finish_invoice_upload", { invoice: id });

    const attempt = await f.stranger.client.storage.from("invoices").download(path);
    expect(attempt.data).toBeNull();
    expect(attempt.error).not.toBeNull();
  });
});

describe("what the storage policies refuse", () => {
  it("refuses a file for which no pending invoice exists", async () => {
    const result = await store(f.member, `${f.orgId}/00000000-0000-4000-8000-000000000001`, pdf());
    expect(result.error).not.toBeNull();
  });

  it("refuses to overwrite a finished invoice's file, even with upsert", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes);
    await f.member.client.rpc("finish_invoice_upload", { invoice: id });

    const overwrite = await store(f.member, path, pdf(), "application/pdf", true);
    expect(overwrite.error).not.toBeNull();
    const still = await f.owner.client.storage.from("invoices").download(path);
    expect(sha256Hex(new Uint8Array(await still.data!.arrayBuffer()))).toBe(sha256Hex(bytes));
  });

  it("makes the bucket itself refuse a type outside PDF, PNG and JPEG", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    const result = await store(f.member, path, bytes, "text/plain");
    expect(result.error).not.toBeNull();
    await f.member.client.rpc("abort_invoice_upload", { invoice: id });
  });

  it("makes the bucket itself refuse a file over 4 MiB, even if the database row claimed less", async () => {
    const bytes = pdf(4 * 1024 * 1024 + 1);
    const small = pdf();
    const { id, path } = await startUpload(f.member, small);
    const result = await store(f.member, path, bytes);
    expect(result.error).not.toBeNull();
    await f.member.client.rpc("abort_invoice_upload", { invoice: id });
  });

  it("does not let anyone delete a finished invoice's file while its invoice exists", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes);
    await f.member.client.rpc("finish_invoice_upload", { invoice: id });

    for (const user of [f.member, f.admin, f.owner]) {
      const attempt = await user.client.storage.from("invoices").remove([path]);
      expect(attempt.data).toEqual([]);
    }
    const still = await f.owner.client.storage.from("invoices").download(path);
    expect(still.error).toBeNull();
  });
});

describe("who can read a stored file", () => {
  it("shows a file to other members only once its invoice is finished", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes);

    // Pending: only its uploader sees it. Other members, even admins and owners, do not (it is "never visible").
    expect((await f.member.client.storage.from("invoices").download(path)).error).toBeNull();
    for (const other of [f.approver, f.admin, f.owner]) {
      expect((await other.client.storage.from("invoices").download(path)).error).not.toBeNull();
      expect((await other.client.storage.from("invoices").createSignedUrl(path, 30)).error).not.toBeNull();
    }

    await f.member.client.rpc("finish_invoice_upload", { invoice: id });
    for (const other of [f.approver, f.admin, f.owner]) {
      expect((await other.client.storage.from("invoices").download(path)).error).toBeNull();
    }
  });
});

describe("failures", () => {
  it("finish refuses a file whose real size differs from the announced one", async () => {
    const announced = pdf(600);
    const { id, path } = await startUpload(f.member, announced);
    await store(f.member, path, pdf(601));
    const finished = await f.member.client.rpc("finish_invoice_upload", { invoice: id });
    expect(finished.error?.message).toBe("size_mismatch");

    // Cleanup order matters: remove the file while the pending row still exists, then abort.
    const removed = await f.member.client.storage.from("invoices").remove([path]);
    expect(removed.data).toHaveLength(1);
    expect((await f.member.client.rpc("abort_invoice_upload", { invoice: id })).error).toBeNull();
    const pending = await f.owner.client.from("invoices").select("id").eq("id", id);
    expect(pending.data).toEqual([]);
  });

  it("finish refuses a file stored under a different type than announced", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes, "image/png");
    const finished = await f.member.client.rpc("finish_invoice_upload", { invoice: id });
    expect(finished.error?.message).toBe("type_mismatch");
    await f.member.client.storage.from("invoices").remove([path]);
    await f.member.client.rpc("abort_invoice_upload", { invoice: id });
  });

  it("refuses to abort while the file is stored, so the row keeps accounting for its space", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes);

    const early = await f.member.client.rpc("abort_invoice_upload", { invoice: id });
    expect(early.error?.message).toBe("delete_file_first");
    // The pending row is still there, so the uploader can still remove their own file, and then abort.
    const removed = await f.member.client.storage.from("invoices").remove([path]);
    expect(removed.data).toHaveLength(1);
    expect((await f.member.client.rpc("abort_invoice_upload", { invoice: id })).error).toBeNull();
  });

  it("does not let an admin remove a fresh pending upload's file; only its uploader can", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes);

    const byAdmin = await f.admin.client.storage.from("invoices").remove([path]);
    expect(byAdmin.data).toEqual([]);
    const byUploader = await f.member.client.storage.from("invoices").remove([path]);
    expect(byUploader.data).toHaveLength(1);
    await f.member.client.rpc("abort_invoice_upload", { invoice: id });
  });

  it("deleting an invoice removes the row, then an admin removes the file", async () => {
    const bytes = pdf();
    const { id, path } = await startUpload(f.member, bytes);
    await store(f.member, path, bytes);
    await f.member.client.rpc("finish_invoice_upload", { invoice: id });

    await withoutApproval(id);
    expect((await f.member.client.rpc("delete_invoice", { invoice: id })).error?.message).toBe("forbidden");
    expect((await f.admin.client.rpc("delete_invoice", { invoice: id })).error).toBeNull();
    const removed = await f.admin.client.storage.from("invoices").remove([path]);
    expect(removed.data).toHaveLength(1);

    // The same file can be uploaded again afterwards.
    const again = await startUpload(f.member, bytes);
    expect(again.id).not.toBe(id);
    await f.member.client.rpc("abort_invoice_upload", { invoice: again.id });
  });
});
