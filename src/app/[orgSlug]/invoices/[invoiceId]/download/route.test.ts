import { beforeEach, describe, expect, it, vi } from "vitest";

// The route handler's own glue: who is asked, in what order, and exactly what is answered. The pieces behind it
// (service, repo, storage) have their own tests; here they are replaced so every branch can be reached.
const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getMembershipForSlug: vi.fn(),
  getInvoiceDownload: vi.fn(),
}));

vi.mock("@/features/auth/queries", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/features/organizations/queries", () => ({ getMembershipForSlug: mocks.getMembershipForSlug }));
vi.mock("@/features/invoices/queries", () => ({ getInvoiceDownload: mocks.getInvoiceDownload }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ NEXT_PUBLIC_APP_URL: "http://localhost:3000" }) }));

import { NextRequest } from "next/server";
import { GET } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

function call(slug = "acme", invoiceId = ID) {
  const request = new NextRequest(`http://localhost:3000/${slug}/invoices/${invoiceId}/download`);
  return GET(request, { params: Promise.resolve({ orgSlug: slug, invoiceId }) } as never);
}

beforeEach(() => {
  mocks.getCurrentUser.mockReset().mockResolvedValue({ id: "u1" });
  mocks.getMembershipForSlug.mockReset().mockResolvedValue({ org: { id: ORG, slug: "acme" }, role: "member" });
  mocks.getInvoiceDownload.mockReset().mockResolvedValue({ ok: true, url: "http://storage.test/sign/x?token=t" });
});

describe("download route", () => {
  it("redirects a member to the signed link, uncached and without a referrer", async () => {
    const response = await call();
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://storage.test/sign/x?token=t");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(mocks.getInvoiceDownload).toHaveBeenCalledWith(ORG, ID); // the organization comes from the membership
  });

  it("sends a signed-out visitor to sign in with the way back, and asks nothing else", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("next")).toBe(`/acme/invoices/${ID}/download`);
    expect(mocks.getMembershipForSlug).not.toHaveBeenCalled();
    expect(mocks.getInvoiceDownload).not.toHaveBeenCalled();
  });

  it("answers a non-member with a plain 404 and never asks for a link", async () => {
    mocks.getMembershipForSlug.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.getInvoiceDownload).not.toHaveBeenCalled();
  });

  it("answers an invoice that is not visible in this organization with the same 404", async () => {
    mocks.getInvoiceDownload.mockResolvedValue({ ok: false, reason: "not_found" });
    const missing = await call();
    mocks.getMembershipForSlug.mockResolvedValue(null);
    const stranger = await call();
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe(await stranger.text());
  });

  it("says 'try again' (503), uncached, when storage cannot prepare the file", async () => {
    mocks.getInvoiceDownload.mockResolvedValue({ ok: false, reason: "unavailable" });
    const response = await call();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
  });
});
