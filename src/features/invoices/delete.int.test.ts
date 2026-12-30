import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { withoutApproval } from "@/test/database";
import { createOrgFixture, type OrgFixture } from "@/test/fixtures";
import type { TestUser } from "@/test/integration";
import { createInvoiceDeleteRepo, createInvoiceQueryRepo, createInvoiceRepo } from "./repo";
import { deleteInvoice, getDownloadLink, listInvoices, uploadInvoice, type InvoiceDeleteRepo } from "./service";
import type { OrgRole } from "@/features/organizations/service";

// Spec 002 T6, against the real local stack: the row goes through delete_invoice, the file through the real Storage
// API, with a signed-in user per role. Run `npm run db:start` first.

let f: OrgFixture;
beforeAll(async () => {
  f = await createOrgFixture("invoice-delete");
});

function pdf(size = 400): Uint8Array {
  const bytes = new Uint8Array(randomBytes(size));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
}

async function upload(user: TestUser, bytes = pdf(), orgId = f.orgId) {
  const result = await uploadInvoice({ orgId, file: { bytes, name: "to-delete.pdf" } }, { repo: createInvoiceRepo(user.client) });
  if (!result.ok) throw new Error(`upload failed: ${result.reason}`);
  await withoutApproval(result.invoiceId); // an invoice with an approval cannot be deleted (spec 004 rule 18)
  return result.invoiceId;
}

const remove = (user: TestUser, role: OrgRole, invoiceId: string, orgId = f.orgId, repo?: InvoiceDeleteRepo) =>
  deleteInvoice({ orgId, invoiceId }, { role }, { repo: repo ?? createInvoiceDeleteRepo(user.client), sleep: async () => {} });

const listed = async (user: TestUser, orgId = f.orgId) =>
  (await listInvoices({ orgId, page: 1 }, { repo: createInvoiceQueryRepo(user.client) })).rows.map((r) => r.id);
const fileExists = async (user: TestUser, invoiceId: string, orgId = f.orgId) =>
  !(await user.client.storage.from("invoices").download(`${orgId}/${invoiceId}`)).error;

describe("deleting an invoice", () => {
  it.each([
    ["owner", () => f.owner],
    ["admin", () => f.admin],
  ] as const)("lets an %s delete it: the row and the file are gone, and the same file can be uploaded again", async (role, who) => {
    const bytes = pdf();
    const id = await upload(f.member, bytes);
    expect(await listed(f.member)).toContain(id);
    expect(await fileExists(f.member, id)).toBe(true);

    expect(await remove(who(), role, id)).toEqual({ ok: true, invoiceId: id, fileRemoved: true });

    expect(await listed(f.member)).not.toContain(id);
    expect(await fileExists(f.member, id)).toBe(false);
    expect(await getDownloadLink({ orgId: f.orgId, invoiceId: id }, { repo: createInvoiceQueryRepo(f.member.client) })).toEqual({
      ok: false,
      reason: "not_found",
    });

    // Its hash is free again: the same bytes upload as a brand-new invoice.
    const again = await upload(f.member, bytes);
    expect(again).not.toBe(id);
  });

  it("refuses a member and an approver in the service, before the database is asked", async () => {
    const id = await upload(f.owner);
    for (const [user, role] of [[f.member, "member"], [f.approver, "approver"]] as const) {
      expect(await remove(user, role, id)).toEqual({ ok: false, reason: "forbidden" });
    }
    expect(await listed(f.owner)).toContain(id);
    expect(await fileExists(f.owner, id)).toBe(true);
  });

  it("refuses a member and an approver in the database too, even if the service were bypassed", async () => {
    const id = await upload(f.owner);
    for (const user of [f.member, f.approver]) {
      const direct = await user.client.rpc("delete_invoice", { invoice: id });
      expect(direct.error?.message).toBe("forbidden");
    }
    // And straight at storage: nobody can remove the file of an invoice that still exists.
    for (const user of [f.member, f.approver, f.admin, f.owner]) {
      expect((await user.client.storage.from("invoices").remove([`${f.orgId}/${id}`])).data).toEqual([]);
    }
    expect(await listed(f.owner)).toContain(id);
    expect(await fileExists(f.owner, id)).toBe(true);
  });

  it("answers not_found for another organization's invoice, an unknown id, and an id under the wrong organization", async () => {
    const id = await upload(f.member);
    // A stranger who owns another organization cannot delete it, whichever organization they name.
    expect(await remove(f.stranger, "owner", id, f.orgId)).toEqual({ ok: false, reason: "not_found" });
    expect(await remove(f.stranger, "owner", id, f.strangerOrgId)).toEqual({ ok: false, reason: "not_found" });
    // An owner of the real organization naming the wrong one.
    expect(await remove(f.owner, "owner", id, f.strangerOrgId)).toEqual({ ok: false, reason: "not_found" });
    expect(await remove(f.owner, "owner", "00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, reason: "not_found" });
    expect(await listed(f.owner)).toContain(id);
    expect(await fileExists(f.owner, id)).toBe(true);
  });

  it("deleting twice is not_found the second time", async () => {
    const id = await upload(f.member);
    expect((await remove(f.owner, "owner", id)).ok).toBe(true);
    expect(await remove(f.owner, "owner", id)).toEqual({ ok: false, reason: "not_found" });
  });

  it("does not claim the file is gone when storage refuses to remove it", async () => {
    const id = await upload(f.member);
    const real = createInvoiceDeleteRepo(f.admin.client);
    // The row is NOT deleted (as if the role had changed between the two steps), so storage refuses the removal with
    // an empty answer and no error: indistinguishable from "already gone" unless someone looks.
    const rowKept: InvoiceDeleteRepo = { ...real, deleteRow: async () => ({ error: null }) };
    expect(await remove(f.admin, "admin", id, f.orgId, rowKept)).toEqual({ ok: true, invoiceId: id, fileRemoved: false });
    expect(await fileExists(f.owner, id)).toBe(true);
    // Clean up properly.
    expect((await remove(f.admin, "admin", id)).ok).toBe(true);
  });

  it("still deletes the invoice when the file cannot be removed, and says so; an admin can remove the file later", async () => {
    const id = await upload(f.member);
    const real = createInvoiceDeleteRepo(f.admin.client);
    const broken: InvoiceDeleteRepo = { ...real, removeFile: async () => ({ removed: false, error: { message: "storage down" } }) };

    expect(await remove(f.admin, "admin", id, f.orgId, broken)).toEqual({ ok: true, invoiceId: id, fileRemoved: false });
    expect(await listed(f.owner)).not.toContain(id);
    expect(await fileExists(f.owner, id)).toBe(true); // left behind, invisible in the list, but not lost track of

    // With no invoice row accounting for it any more, an admin can clean it up through the Storage API.
    expect((await f.admin.client.storage.from("invoices").remove([`${f.orgId}/${id}`])).data).toHaveLength(1);
    expect(await fileExists(f.owner, id)).toBe(false);
  });
});
