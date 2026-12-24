import { describe, expect, it, vi } from "vitest";
import {
  createOrganization,
  findMembership,
  listMyOrganizations,
  type OrgRepo,
  type OrgSummary,
} from "./service";

const acme: OrgSummary = { id: "11111111-1111-1111-1111-111111111111", name: "Acme", slug: "acme" };

function fakeRepo(overrides: Partial<OrgRepo> = {}): OrgRepo {
  return {
    createOrganization: vi.fn(async () => ({ org: acme, error: null })),
    findMembership: vi.fn(async () => null),
    listForUser: vi.fn(async () => []),
    ...overrides,
  };
}

describe("createOrganization", () => {
  it("passes the trimmed name to the repo and returns the organization", async () => {
    const repo = fakeRepo();
    const result = await createOrganization({ name: "  Acme " }, { repo });
    expect(result).toEqual({ ok: true, org: acme });
    expect(repo.createOrganization).toHaveBeenCalledWith("Acme");
  });

  it("rejects invalid names without calling the repo", async () => {
    for (const name of ["", "a", " a ", "x".repeat(61), null, 7]) {
      const repo = fakeRepo();
      expect(await createOrganization({ name }, { repo })).toEqual({
        ok: false,
        reason: "invalid_name",
      });
      expect(repo.createOrganization).not.toHaveBeenCalled();
    }
  });

  it("maps database error codes to stable reasons", async () => {
    const cases = [
      ["invalid_organization_name", "invalid_name"],
      ["not_authenticated", "not_authenticated"],
      ["organization_limit_reached", "limit_reached"],
      ["something else entirely", "unavailable"],
    ] as const;
    for (const [message, reason] of cases) {
      const repo = fakeRepo({
        createOrganization: vi.fn(async () => ({ org: null, error: { message } })),
      });
      expect(await createOrganization({ name: "Acme" }, { repo })).toEqual({ ok: false, reason });
    }
  });

  it("treats an empty successful response as unavailable", async () => {
    const repo = fakeRepo({ createOrganization: vi.fn(async () => ({ org: null, error: null })) });
    expect(await createOrganization({ name: "Acme" }, { repo })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("answers unavailable instead of throwing when the database cannot be reached (issue #28)", async () => {
    const repo = fakeRepo({
      createOrganization: vi.fn(async () => {
        throw new Error("fetch failed");
      }),
    });
    expect(await createOrganization({ name: "Acme" }, { repo })).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("findMembership", () => {
  it("returns the organization and role for a member", async () => {
    const repo = fakeRepo({ findMembership: vi.fn(async () => ({ org: acme, role: "owner" as const })) });
    expect(await findMembership({ slug: "acme", userId: "u1" }, { repo })).toEqual({
      org: acme,
      role: "owner",
    });
    expect(repo.findMembership).toHaveBeenCalledWith("acme", "u1");
  });

  it("returns null for a non-member or unknown organization (indistinguishable)", async () => {
    const repo = fakeRepo();
    expect(await findMembership({ slug: "acme", userId: "u1" }, { repo })).toBeNull();
  });

  it("returns null for malformed slugs without querying", async () => {
    for (const slug of ["", "ACME", "a b", "../etc", "a".repeat(49), "%00"]) {
      const repo = fakeRepo();
      expect(await findMembership({ slug, userId: "u1" }, { repo })).toBeNull();
      expect(repo.findMembership).not.toHaveBeenCalled();
    }
  });
});

describe("listMyOrganizations", () => {
  it("returns the caller's organizations sorted by name, ignoring case", async () => {
    const rows = [
      { org: { id: "3", name: "zeta", slug: "zeta" }, role: "member" as const },
      { org: { id: "1", name: "Acme", slug: "acme" }, role: "owner" as const },
      { org: { id: "2", name: "beta", slug: "beta" }, role: "admin" as const },
    ];
    const repo = fakeRepo({ listForUser: vi.fn(async () => rows) });
    const result = await listMyOrganizations({ userId: "u1" }, { repo });
    expect(result.map((entry) => entry.org.name)).toEqual(["Acme", "beta", "zeta"]);
    expect(repo.listForUser).toHaveBeenCalledWith("u1");
  });

  it("returns an empty list for a user with no organizations", async () => {
    expect(await listMyOrganizations({ userId: "u1" }, { repo: fakeRepo() })).toEqual([]);
  });
});
