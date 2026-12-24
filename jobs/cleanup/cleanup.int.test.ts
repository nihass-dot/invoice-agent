import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "@/features/invoices/file";
import { createInvoiceRepo } from "@/features/invoices/repo";
import { uploadInvoice } from "@/features/invoices/service";
import type { Database } from "@/lib/db/database.types";
import { createOrgFixture, makeOrg, type OrgFixture } from "@/test/fixtures";
import { runCleanup } from "./core.ts";
import { createCleanupRepo } from "./repo.ts";

// Spec 007 T2: the cleanup job against the local Supabase stack. The job holds the service-role key; the local stack's
// key is a fixed development value, passed in the environment (CI exports it from `supabase status`). The grace period
// is 0 here (allowed only against a local stack) so nothing has to be aged.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const BUCKET = "invoices";

function pdf(size = 600): Uint8Array {
  const bytes = new Uint8Array(randomBytes(size));
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
  return bytes;
}

let f: OrgFixture;
let admin: ReturnType<typeof createClient<Database>>;
const job = () => runCleanup(createCleanupRepo(admin), { apply: true, graceHours: 0 });
const exists = async (name: string) => {
  const [folder, file] = name.split("/");
  const { data } = await admin.storage.from(BUCKET).list(folder, { search: file });
  return (data ?? []).some((object) => object.name === file);
};
const rowExists = async (id: string) => {
  const { data } = await admin.from("invoices").select("id").eq("id", id).maybeSingle();
  return data !== null;
};

beforeAll(async () => {
  if (!url || !serviceKey) {
    throw new Error("Set SUPABASE_SERVICE_ROLE_KEY (from `npx supabase status -o json`) to run the cleanup tests.");
  }
  admin = createClient<Database>(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  f = await createOrgFixture("cleanup");
});

describe("the cleanup job", () => {
  it("removes a stale upload's stored file, then its row, and frees the organization's limits", async () => {
    const bytes = pdf();
    const repo = createInvoiceRepo(f.member.client);
    // Create the pending row and store the file, but never finish: the debris spec 002 leaves behind.
    const pending = await repo.createPending({
      orgId: f.orgId,
      fileName: "abandoned.pdf",
      contentType: "application/pdf",
      sizeBytes: bytes.byteLength,
      sha256: sha256Hex(bytes),
    });
    if (!pending.ok) throw new Error(`could not start the upload: ${pending.code}`);
    expect((await repo.storeFile(pending.path, bytes, "application/pdf")).error).toBeNull();

    const report = await job();
    const mine = report.lines.filter((line) => line.ref === pending.path || line.ref === pending.invoiceId);
    expect(mine.map((line) => [line.action, line.outcome])).toEqual([
      ["remove_file", "removed"],
      ["release_row", "removed"],
    ]);
    expect(await exists(pending.path)).toBe(false);
    expect(await rowExists(pending.invoiceId)).toBe(false);

    // The same bytes upload again as a new invoice: no pending row or file holds them any more.
    const again = await uploadInvoice(
      { orgId: f.orgId, file: { bytes, name: "abandoned.pdf" } },
      { repo: createInvoiceRepo(f.admin.client) },
    );
    expect(again.ok).toBe(true);
  });

  it("removes a file that no invoice accounts for, and leaves finished invoices and other organizations alone", async () => {
    const kept = await uploadInvoice({ orgId: f.orgId, file: { bytes: pdf(), name: "kept.pdf" } }, { repo: createInvoiceRepo(f.owner.client) });
    const other = await uploadInvoice({ orgId: f.strangerOrgId, file: { bytes: pdf(), name: "other.pdf" } }, { repo: createInvoiceRepo(f.stranger.client) });
    if (!kept.ok || !other.ok) throw new Error("could not upload the invoices to keep");

    const orphan = `${f.orgId}/${randomUUID()}`;
    expect((await admin.storage.from(BUCKET).upload(orphan, pdf(), { contentType: "application/pdf" })).error).toBeNull();

    const report = await job();
    expect(report.lines.find((line) => line.ref === orphan)).toMatchObject({ kind: "orphan_file", outcome: "removed" });
    expect(await exists(orphan)).toBe(false);

    for (const [org, id] of [[f.orgId, kept.invoiceId], [f.strangerOrgId, other.invoiceId]]) {
      expect(await rowExists(id)).toBe(true);
      expect(await exists(`${org}/${id}`)).toBe(true);
      expect(report.lines.some((line) => line.ref.includes(id))).toBe(false);
    }
  });

  it("removes the files of an organization deleted in the database", async () => {
    const org = await makeOrg(f.stranger, `Doomed ${Math.random().toString(36).slice(2, 8)}`);
    const up = await uploadInvoice({ orgId: org.id, file: { bytes: pdf(), name: "doomed.pdf" } }, { repo: createInvoiceRepo(f.stranger.client) });
    if (!up.ok) throw new Error("could not upload to the doomed organization");
    const name = `${org.id}/${up.invoiceId}`;

    // No feature deletes organizations; the database does it (rows cascade, files stay in Storage).
    expect((await admin.from("organizations").delete().eq("id", org.id)).error).toBeNull();
    expect(await exists(name)).toBe(true);

    const report = await job();
    expect(report.lines.find((line) => line.ref === name)).toMatchObject({ kind: "org_deleted_file", outcome: "removed" });
    expect(await exists(name)).toBe(false);
  });

  it("changes nothing in a dry run", async () => {
    const orphan = `${f.orgId}/${randomUUID()}`;
    expect((await admin.storage.from(BUCKET).upload(orphan, pdf(), { contentType: "application/pdf" })).error).toBeNull();
    const report = await runCleanup(createCleanupRepo(admin), { apply: false, graceHours: 0 });
    expect(report.lines.find((line) => line.ref === orphan)?.outcome).toBe("would_remove");
    expect(await exists(orphan)).toBe(true);
    await job(); // leave no debris behind
  });

  it("keeps young debris with the default 24-hour grace period", async () => {
    const orphan = `${f.orgId}/${randomUUID()}`;
    expect((await admin.storage.from(BUCKET).upload(orphan, pdf(), { contentType: "application/pdf" })).error).toBeNull();
    const report = await runCleanup(createCleanupRepo(admin), { apply: true, graceHours: 24 });
    expect(report.lines.some((line) => line.ref === orphan)).toBe(false);
    expect(await exists(orphan)).toBe(true);
    await job();
  });
});
