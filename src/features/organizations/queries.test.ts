import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Membership } from "./service";

const getCurrentUser = vi.fn();
const listForUser = vi.fn<(userId: string) => Promise<Membership[]>>();
const findMembership = vi.fn();

vi.mock("@/features/auth/queries", () => ({ getCurrentUser: () => getCurrentUser() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("./repo", () => ({ createOrgRepo: () => ({ listForUser, findMembership }) }));

const { getMembershipForSlug } = await import("./queries");

const acme: Membership = { org: { id: "1", name: "Acme", slug: "acme" }, role: "member" };
const beta: Membership = { org: { id: "2", name: "Beta", slug: "beta" }, role: "owner" };

describe("getMembershipForSlug", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue({ id: "user-1", email: null });
    listForUser.mockResolvedValue([beta, acme]);
  });

  it("returns the caller's own role in that organization, from the list the menu also uses", async () => {
    expect(await getMembershipForSlug("acme")).toEqual(acme);
    expect(await getMembershipForSlug("beta")).toEqual(beta);
    expect(listForUser).toHaveBeenCalledWith("user-1");
    expect(findMembership).not.toHaveBeenCalled(); // a second read of the same rows (issue #58)
  });

  it("returns null for an organization the caller is not in, and for a slug that only looks similar", async () => {
    for (const slug of ["other", "acm", "ACME", "acme ", ""]) expect(await getMembershipForSlug(slug)).toBeNull();
  });

  it("returns null and reads nothing when signed out", async () => {
    getCurrentUser.mockResolvedValue(null);
    expect(await getMembershipForSlug("acme")).toBeNull();
    expect(listForUser).not.toHaveBeenCalled();
  });

  it("does not turn a database error into 'not a member'", async () => {
    listForUser.mockRejectedValue(new Error("down"));
    await expect(getMembershipForSlug("acme")).rejects.toThrow("down");
  });
});
