import { beforeAll, describe, expect, it } from "vitest";
import { createInvoiceRepo } from "@/features/invoices/repo";
import { uploadInvoice } from "@/features/invoices/service";
import { readAgain, waitForPerson } from "@/test/database";
import { createOrgFixture, type OrgFixture } from "@/test/fixtures";
import type { TestUser } from "@/test/integration";
import { uniquePdf } from "@/test/samples";
import { createExtractionQueryRepo } from "./repo";
import { listExtractions } from "./service";

// An invoice's readings as the pages get them, against the real local Supabase. The workflow makes them (spec 004): its own
// tests are in `services/bridge`, and the limits are tested in `supabase/tests/database`. Run `npm run db:start` first.

let f: OrgFixture;
beforeAll(async () => {
  f = await createOrgFixture("extractions");
});

const history = (user: TestUser, invoiceId: string) => listExtractions({ invoiceId }, { repo: createExtractionQueryRepo(user.client) });

describe("an invoice's readings", () => {
  it("are listed newest first for every member, and for nobody else", async () => {
    const uploaded = await uploadInvoice({ orgId: f.orgId, file: { bytes: uniquePdf(), name: "march.pdf" } }, { repo: createInvoiceRepo(f.member.client) });
    if (!uploaded.ok) throw new Error(`upload failed: ${uploaded.reason}`);
    const { invoiceId } = uploaded;
    expect(await history(f.member, invoiceId)).toEqual([]);

    await waitForPerson(invoiceId, { vendor: "First Ltd", total: 123_456, currency: "EUR" });
    await readAgain(invoiceId, { vendor: "Second Ltd" });
    for (const user of [f.owner, f.admin, f.approver, f.member]) {
      const runs = await history(user, invoiceId);
      expect(runs.map((run) => [run.vendorName, run.status, run.requestedBy])).toEqual([["Second Ltd", "succeeded", null], ["First Ltd", "succeeded", null]]);
      expect(runs[1]).toMatchObject({ totalMinor: 123_456, currency: "EUR", errorCode: null, model: "fake-model", confidence: { vendor_name: 0.97 } });
    }
    expect(await history(f.stranger, invoiceId)).toEqual([]);
  });
});
