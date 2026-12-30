import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createOrgFixture, type OrgFixture } from "@/test/fixtures";
import type { TestUser } from "@/test/integration";
import { createInvoiceQueryRepo, createInvoiceRepo } from "./repo";
import { getInvoice, listInvoices, uploadInvoice } from "./service";

// Spec 002 T4, against the real local stack: the list and detail reads through the real repo, with real
// users. Run `npm run db:start` first.

let f: OrgFixture;
beforeAll(async () => {
  f = await createOrgFixture("invoice-read");
});

function pdf(size = 200): Uint8Array {
  const bytes = new Uint8Array(randomBytes(size));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
}

async function upload(user: TestUser, name: string, bytes = pdf()) {
  const result = await uploadInvoice(
    { orgId: f.orgId, file: { bytes, name } },
    { repo: createInvoiceRepo(user.client) },
  );
  if (!result.ok) throw new Error(`upload failed: ${result.reason}`);
  return result.invoiceId;
}

const list = (user: TestUser, orgId: string, page: unknown = 1) =>
  listInvoices({ orgId, page }, { repo: createInvoiceQueryRepo(user.client) });
const find = (user: TestUser, id: string) => getInvoice({ invoiceId: id }, { repo: createInvoiceQueryRepo(user.client) });

describe("listing and reading invoices through the real stack", () => {
  it("shows an invoice to every member, with the uploader's email, newest first", async () => {
    const first = await upload(f.member, "first.pdf");
    const second = await upload(f.admin, "<b>second</b>.pdf");

    for (const reader of [f.owner, f.admin, f.approver, f.member]) {
      const page = await list(reader, f.orgId);
      expect(page.rows.map((r) => r.id)).toEqual([second, first]);
      expect(page.rows[0]).toMatchObject({
        fileName: "<b>second</b>.pdf", // kept as text; the page escapes it
        uploaderEmail: f.admin.email,
        status: "processing",
        contentType: "application/pdf",
      });
      expect(page.rows[1].uploaderEmail).toBe(f.member.email);
      expect(page.total).toBe(2);
    }
  });

  it("returns the invoice detail with the hash, and nothing for other organizations", async () => {
    const id = await upload(f.owner, "detail.pdf");
    expect(await find(f.approver, id)).toMatchObject({ id, orgId: f.orgId, fileName: "detail.pdf", uploaderEmail: f.owner.email });
    expect((await find(f.approver, id))?.sha256).toMatch(/^[0-9a-f]{64}$/);

    expect(await find(f.stranger, id)).toBeNull();
    await expect(list(f.stranger, f.orgId)).rejects.toThrow(/forbidden/);
    // The stranger's own organization is empty and unaffected.
    expect((await list(f.stranger, f.strangerOrgId)).total).toBe(0);
  });

  it("never lists or finds a pending upload, not even for its uploader", async () => {
    const bytes = pdf();
    const real = createInvoiceRepo(f.member.client);
    const pending = await real.createPending({
      orgId: f.orgId,
      fileName: "pending.pdf",
      contentType: "application/pdf",
      sizeBytes: bytes.byteLength,
      sha256: (await import("./file")).sha256Hex(bytes),
    });
    expect(pending.ok).toBe(true);
    if (!pending.ok) return;

    expect((await list(f.member, f.orgId)).rows.some((r) => r.fileName === "pending.pdf")).toBe(false);
    expect(await find(f.member, pending.invoiceId)).toBeNull();
    await real.abort(pending.invoiceId);
  });

  it("pages 25 at a time without repeating or skipping an invoice", { timeout: 120_000 }, async () => {
    const g = await createOrgFixture("invoice-pages");
    const ids: string[] = [];
    const users = [g.owner, g.admin, g.approver, g.member]; // each member may have at most 5 uploads in progress
    for (let start = 0; start < 30; start += 6) {
      const batch = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          uploadInvoice(
            { orgId: g.orgId, file: { bytes: pdf(60 + start + i), name: `inv-${start + i}.pdf` } },
            { repo: createInvoiceRepo(users[i % users.length].client) },
          ),
        ),
      );
      for (const r of batch) {
        expect(r.ok).toBe(true);
        if (r.ok) ids.push(r.invoiceId);
      }
    }
    const one = await listInvoices({ orgId: g.orgId, page: 1 }, { repo: createInvoiceQueryRepo(g.owner.client) });
    const two = await listInvoices({ orgId: g.orgId, page: "2" }, { repo: createInvoiceQueryRepo(g.owner.client) });
    expect(one).toMatchObject({ total: 30, totalPages: 2, hasNext: true, hasPrevious: false });
    expect(one.rows).toHaveLength(25);
    expect(two).toMatchObject({ page: 2, hasNext: false, hasPrevious: true });
    expect(two.rows).toHaveLength(5);
    expect(new Set([...one.rows, ...two.rows].map((r) => r.id))).toEqual(new Set(ids));
  });
});
