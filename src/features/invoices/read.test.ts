import { describe, expect, it } from "vitest";
import { getInvoice, listInvoices, PAGE_SIZE, type InvoiceQueryRepo, type InvoiceDetail } from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

function repo(total: number, find: InvoiceDetail | null = null) {
  const calls: { orgId: string; page: number }[] = [];
  const fake: InvoiceQueryRepo = {
    async list(orgId, page) {
      calls.push({ orgId, page });
      const start = (page - 1) * PAGE_SIZE;
      const count = Math.max(0, Math.min(PAGE_SIZE, total - start));
      return {
        // Like the database: the total travels on the rows, so an empty page knows nothing about it.
        total: count === 0 ? 0 : total,
        rows: Array.from({ length: count }, (_, i) => ({
          id: `row-${start + i}`,
          fileName: "a.pdf",
          contentType: "application/pdf",
          sizeBytes: 10,
          uploaderEmail: null,
          uploadedAt: "2026-03-01T10:00:00Z",
          status: "uploaded" as const,
        })),
      };
    },
    async find() {
      return find;
    },
  };
  return { fake, calls };
}

describe("listInvoices", () => {
  it("works out the page, the total and the next and previous links", async () => {
    const { fake } = repo(60);
    const first = await listInvoices({ orgId: ORG, page: 1 }, { repo: fake });
    expect(first).toMatchObject({ page: 1, total: 60, totalPages: 3, hasPrevious: false, hasNext: true });
    expect(first.rows).toHaveLength(25);

    const last = await listInvoices({ orgId: ORG, page: 3 }, { repo: fake });
    expect(last).toMatchObject({ page: 3, hasPrevious: true, hasNext: false });
    expect(last.rows).toHaveLength(10);
  });

  it("is exactly one page for 25 invoices and two for 26", async () => {
    expect((await listInvoices({ orgId: ORG, page: 1 }, { repo: repo(25).fake })).totalPages).toBe(1);
    expect((await listInvoices({ orgId: ORG, page: 1 }, { repo: repo(26).fake })).totalPages).toBe(2);
    expect((await listInvoices({ orgId: ORG, page: 1 }, { repo: repo(25).fake })).hasNext).toBe(false);
    expect((await listInvoices({ orgId: ORG, page: 1 }, { repo: repo(26).fake })).hasNext).toBe(true);
  });

  it("shows an empty organization as one empty page", async () => {
    expect(await listInvoices({ orgId: ORG, page: 1 }, { repo: repo(0).fake })).toMatchObject({
      rows: [],
      total: 0,
      totalPages: 1,
      hasNext: false,
      hasPrevious: false,
    });
  });

  it("shows the last page, with the real total, when the page is past the end", async () => {
    const result = await listInvoices({ orgId: ORG, page: 9 }, { repo: repo(30).fake });
    expect(result).toMatchObject({ page: 2, total: 30, totalPages: 2, clamped: true, hasPrevious: true, hasNext: false });
    expect(result.rows).toHaveLength(5);
  });

  it("falls back to page 1 of an empty organization, and does not clamp a page that exists", async () => {
    expect(await listInvoices({ orgId: ORG, page: 4 }, { repo: repo(0).fake })).toMatchObject({
      page: 1,
      total: 0,
      clamped: true,
      rows: [],
    });
    expect((await listInvoices({ orgId: ORG, page: 2 }, { repo: repo(30).fake })).clamped).toBe(false);
  });

  it("turns a bad page into page 1 and a bad organization into an error, never reaching the repo", async () => {
    for (const page of [0, -3, 1.5, "abc", undefined, 10001]) {
      const { fake, calls } = repo(30);
      const result = await listInvoices({ orgId: ORG, page }, { repo: fake });
      expect(result.page).toBe(1);
      expect(calls).toEqual([{ orgId: ORG, page: 1 }]);
    }
    await expect(listInvoices({ orgId: "nope", page: 1 }, { repo: repo(1).fake })).rejects.toThrow();
  });
});

describe("getInvoice", () => {
  const detail: InvoiceDetail = {
    id: ID,
    orgId: ORG,
    fileName: "a.pdf",
    contentType: "application/pdf",
    sizeBytes: 10,
    sha256: "0".repeat(64),
    uploaderEmail: "a@example.com",
    uploadedAt: "2026-03-01T10:00:00Z",
    status: "uploaded",
  };

  it("returns the invoice, or null when it is not visible", async () => {
    expect(await getInvoice({ invoiceId: ID }, { repo: repo(0, detail).fake })).toEqual(detail);
    expect(await getInvoice({ invoiceId: ID }, { repo: repo(0, null).fake })).toBeNull();
  });

  it("returns null for an id that is not a uuid without asking the database", async () => {
    let asked = false;
    const fake: InvoiceQueryRepo = {
      list: async () => ({ rows: [], total: 0 }),
      find: async () => {
        asked = true;
        return detail;
      },
    };
    expect(await getInvoice({ invoiceId: "../../etc/passwd" }, { repo: fake })).toBeNull();
    expect(asked).toBe(false);
  });
});
