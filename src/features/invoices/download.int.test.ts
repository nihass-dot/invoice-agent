import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { withoutApproval } from "@/test/database";
import { createOrgFixture, type OrgFixture } from "@/test/fixtures";
import type { TestUser } from "@/test/integration";
import { sha256Hex } from "./file";
import { createInvoiceQueryRepo, createInvoiceRepo } from "./repo";
import { getDownloadLink, uploadInvoice } from "./service";

// Spec 002 T5, against the real local stack: signed download links from the real Storage API, used with plain
// fetch exactly as a browser would (no session). Run `npm run db:start` first.

let f: OrgFixture;
beforeAll(async () => {
  f = await createOrgFixture("invoice-download");
});

function pdf(size = 700): Uint8Array {
  const bytes = new Uint8Array(randomBytes(size));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
}

async function upload(user: TestUser, bytes: Uint8Array, name = "march.pdf") {
  const result = await uploadInvoice({ orgId: f.orgId, file: { bytes, name } }, { repo: createInvoiceRepo(user.client) });
  if (!result.ok) throw new Error(`upload failed: ${result.reason}`);
  return result.invoiceId;
}

const link = (user: TestUser, orgId: string, invoiceId: string, seconds?: number) =>
  getDownloadLink({ orgId, invoiceId }, { repo: createInvoiceQueryRepo(user.client), seconds });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The file name a browser would save under, read from Content-Disposition (RFC 6266: filename*= wins over filename=). */
function savedName(disposition: string): string {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (star) return decodeURIComponent(star[1]);
  // Storage percent-encodes the quoted value; browsers decode it before choosing the name, so do the same.
  const plain = /filename="((?:[^"\\]|\\.)*)"/i.exec(disposition) ?? /filename=([^;]+)/i.exec(disposition);
  if (!plain) return "";
  try {
    return decodeURIComponent(plain[1]);
  } catch {
    return plain[1];
  }
}

/** The `exp` and `iat` claims of the signed token in a link, to check its real lifetime. */
function lifetimeSeconds(url: string): number {
  const token = new URL(url).searchParams.get("token") ?? "";
  const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  return claims.exp - claims.iat;
}

describe("downloading an invoice", () => {
  it("gives every member a link that returns the same bytes as an attachment under the file name", async () => {
    const bytes = pdf();
    const id = await upload(f.member, bytes, "March supplier.pdf");

    for (const reader of [f.owner, f.admin, f.approver, f.member]) {
      const result = await link(reader, f.orgId, id);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;

      // No cookies, no auth header: the link alone is the credential, as for a browser following a redirect.
      const response = await fetch(result.url);
      expect(response.status).toBe(200);
      expect(sha256Hex(new Uint8Array(await response.arrayBuffer()))).toBe(sha256Hex(bytes));
      const disposition = response.headers.get("content-disposition") ?? "";
      expect(disposition).toMatch(/^attachment/i);
      expect(savedName(disposition)).toBe("March supplier.pdf");
    }
  });

  it("signs the link for 60 seconds by default", async () => {
    const id = await upload(f.member, pdf());
    const result = await link(f.member, f.orgId, id); // no override: the real default
    expect(result.ok).toBe(true);
    if (result.ok) expect(lifetimeSeconds(result.url)).toBe(60);
  });

  it.each([
    ["a name that tries to end the header value and add another", 'x"; filename="evil.exe\r\nX-Injected: 1', "x filename=evil.exeX-Injected 1.pdf"],
    ["a name pretending to be a web page", "invoice.html", "invoice.pdf"],
    ["a unicode name", "Rechnung 🧾 é ü 請求書.pdf", "Rechnung 🧾 é ü 請求書.pdf"],
    ["a very long name", `${"long ".repeat(80)}.pdf`, null],
  ])("saves %s under a safe name that ends in the real type", async (_label, uploaded, expected) => {
    const id = await upload(f.member, pdf(), uploaded);
    const result = await link(f.member, f.orgId, id);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const response = await fetch(result.url);
    expect(response.status).toBe(200);
    const names = [...response.headers.keys()].filter((name) => name.toLowerCase() === "x-injected");
    expect(names).toEqual([]);
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^attachment/i);
    const name = savedName(disposition);
    expect(name.endsWith(".pdf")).toBe(true);
    expect(name).not.toMatch(/[\r\n"\\/;:*?<>|]/);
    if (expected) expect(name).toBe(expected);
    else expect(Array.from(name).length).toBeLessThanOrEqual(124);
  });

  it("issues no link to a person outside the organization, and the storage API refuses them too", async () => {
    const id = await upload(f.member, pdf());
    expect(await link(f.stranger, f.orgId, id)).toEqual({ ok: false, reason: "not_found" });
    // Asking with the stranger's own organization does not help either.
    expect(await link(f.stranger, f.strangerOrgId, id)).toEqual({ ok: false, reason: "not_found" });
    // And straight at Storage, skipping the app.
    const direct = await f.stranger.client.storage.from("invoices").createSignedUrl(`${f.orgId}/${id}`, 60);
    expect(direct.data).toBeNull();
    expect(direct.error).not.toBeNull();
  });

  it("issues no link for an id under the wrong organization, an unknown id, or a pending upload", async () => {
    const id = await upload(f.member, pdf());
    expect(await link(f.owner, f.strangerOrgId, id)).toEqual({ ok: false, reason: "not_found" });
    expect(await link(f.owner, f.orgId, "00000000-0000-4000-8000-000000000000")).toEqual({
      ok: false,
      reason: "not_found",
    });

    const bytes = pdf();
    const repo = createInvoiceRepo(f.member.client);
    const pending = await repo.createPending({
      orgId: f.orgId,
      fileName: "pending.pdf",
      contentType: "application/pdf",
      sizeBytes: bytes.byteLength,
      sha256: sha256Hex(bytes),
    });
    expect(pending.ok).toBe(true);
    if (!pending.ok) return;
    await repo.storeFile(pending.path, bytes, "application/pdf");
    expect(await link(f.member, f.orgId, pending.invoiceId)).toEqual({ ok: false, reason: "not_found" });
    await repo.removeFile(pending.path);
    await repo.abort(pending.invoiceId);
  });

  it("stops working after its lifetime", { timeout: 30_000 }, async () => {
    // Token expiry has one-second granularity, so use a lifetime that is comfortably longer than the first request.
    const id = await upload(f.member, pdf());
    const result = await link(f.member, f.orgId, id, 5);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(lifetimeSeconds(result.url)).toBe(5);

    expect((await fetch(result.url)).status).toBe(200);
    await sleep(6500);
    const late = await fetch(result.url);
    expect(late.status).toBe(400); // Storage answers an expired token with 400, not a generic failure
    expect(await late.text()).toMatch(/exp/i);
  });

  it("a link keeps working until it expires even after the invoice is deleted, but not once the file is gone", { timeout: 30_000 }, async () => {
    // A signed link is a bearer token: deleting the invoice row does not revoke links already issued (they live at
    // most 60 seconds, which spec 002 states). Removing the file is what makes them fail.
    const bytes = pdf();
    const id = await upload(f.member, bytes);
    const before = await link(f.member, f.orgId, id, 30);
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect((await fetch(before.url)).status).toBe(200);

    await withoutApproval(id);
    expect((await f.admin.client.rpc("delete_invoice", { invoice: id })).error).toBeNull();
    expect(await link(f.member, f.orgId, id)).toEqual({ ok: false, reason: "not_found" }); // no new links
    expect((await fetch(before.url)).status).toBe(200); // the file is still there, so the old link still works

    expect((await f.admin.client.storage.from("invoices").remove([`${f.orgId}/${id}`])).data).toHaveLength(1);
    expect((await fetch(before.url)).ok).toBe(false);
  });
});
