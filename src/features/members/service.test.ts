import { describe, expect, it, vi } from "vitest";
import type { OrgRole } from "@/features/organizations/service";
import {
  changeMemberRole,
  leaveOrganization,
  listMembers,
  removeMember,
  type MemberRepo,
} from "./service";

const orgId = "11111111-1111-4111-8111-111111111111";
const me = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";

function fakeRepo(overrides: Partial<MemberRepo> = {}): MemberRepo {
  return {
    list: vi.fn(async () => []),
    findRole: vi.fn(async () => "member" as OrgRole | null),
    changeRole: vi.fn(async () => ({ changed: true, error: null })),
    remove: vi.fn(async () => ({ removed: true, error: null })),
    ...overrides,
  };
}

const actor = (role: OrgRole, userId = me) => ({ userId, role });

describe("listMembers", () => {
  it("returns the roster the repo returns", async () => {
    const rows = [{ userId: me, email: "a@example.com", role: "owner" as const, joinedAt: "2026-12-21T00:00:00Z" }];
    const repo = fakeRepo({ list: vi.fn(async () => rows) });
    expect(await listMembers({ orgId }, { repo })).toEqual(rows);
    expect(repo.list).toHaveBeenCalledWith(orgId);
  });
});

describe("changeMemberRole", () => {
  it("changes a role when the rules allow it", async () => {
    const repo = fakeRepo({ findRole: vi.fn(async () => "member" as OrgRole) });
    const result = await changeMemberRole({ orgId, userId: other, role: "admin" }, actor("owner"), { repo });
    expect(result).toEqual({ ok: true });
    expect(repo.changeRole).toHaveBeenCalledWith(orgId, other, "admin");
  });

  it("does nothing, successfully, when the role is already that role", async () => {
    const repo = fakeRepo({ findRole: vi.fn(async () => "admin" as OrgRole) });
    expect(await changeMemberRole({ orgId, userId: other, role: "admin" }, actor("owner"), { repo })).toEqual({ ok: true });
    expect(repo.changeRole).not.toHaveBeenCalled();
  });

  it("refuses what the rules forbid, before touching the repo", async () => {
    const cases: [OrgRole, OrgRole, OrgRole][] = [
      ["member", "member", "admin"], // a member cannot change roles
      ["admin", "member", "owner"], // an admin cannot grant owner
      ["admin", "owner", "member"], // an admin cannot touch an owner
    ];
    for (const [actorRole, targetRole, next] of cases) {
      const repo = fakeRepo({ findRole: vi.fn(async () => targetRole) });
      const result = await changeMemberRole({ orgId, userId: other, role: next }, actor(actorRole), { repo });
      expect(result, `${actorRole}: ${targetRole} -> ${next}`).toEqual({ ok: false, reason: "forbidden" });
      expect(repo.changeRole).not.toHaveBeenCalled();
    }
  });

  it("reports a target that is not in the organization, and bad input", async () => {
    const gone = fakeRepo({ findRole: vi.fn(async () => null) });
    expect(await changeMemberRole({ orgId, userId: other, role: "admin" }, actor("owner"), { repo: gone })).toEqual({ ok: false, reason: "not_found" });

    const repo = fakeRepo();
    for (const bad of [{ orgId, userId: "x", role: "admin" }, { orgId, userId: other, role: "boss" }]) {
      expect(await changeMemberRole(bad, actor("owner"), { repo })).toEqual({ ok: false, reason: "invalid_input" });
    }
    expect(repo.findRole).not.toHaveBeenCalled();
  });

  it("explains the last-owner rule, and maps other failures", async () => {
    const lastOwner = fakeRepo({
      findRole: vi.fn(async () => "owner" as OrgRole),
      changeRole: vi.fn(async () => ({ changed: false, error: { message: "last_owner" } })),
    });
    expect(await changeMemberRole({ orgId, userId: me, role: "admin" }, actor("owner"), { repo: lastOwner })).toEqual({ ok: false, reason: "last_owner" });

    const broken = fakeRepo({ changeRole: vi.fn(async () => ({ changed: false, error: { message: "boom" } })) });
    expect(await changeMemberRole({ orgId, userId: other, role: "admin" }, actor("owner"), { repo: broken })).toEqual({ ok: false, reason: "unavailable" });

    // RLS hid the row: nothing changed and no error. Same answer as forbidden.
    const hidden = fakeRepo({ changeRole: vi.fn(async () => ({ changed: false, error: null })) });
    expect(await changeMemberRole({ orgId, userId: other, role: "admin" }, actor("owner"), { repo: hidden })).toEqual({ ok: false, reason: "forbidden" });
  });
});

describe("removeMember", () => {
  it("removes someone the rules allow", async () => {
    const repo = fakeRepo();
    expect(await removeMember({ orgId, userId: other }, actor("admin"), { repo })).toEqual({ ok: true });
    expect(repo.remove).toHaveBeenCalledWith(orgId, other);
  });

  it("refuses an admin removing an owner, and members removing anyone", async () => {
    const ownerTarget = fakeRepo({ findRole: vi.fn(async () => "owner" as OrgRole) });
    expect(await removeMember({ orgId, userId: other }, actor("admin"), { repo: ownerTarget })).toEqual({ ok: false, reason: "forbidden" });
    expect(ownerTarget.remove).not.toHaveBeenCalled();

    const repo = fakeRepo();
    expect(await removeMember({ orgId, userId: other }, actor("member"), { repo })).toEqual({ ok: false, reason: "forbidden" });
    expect(repo.remove).not.toHaveBeenCalled();
  });

  it("reports a missing member, the last owner, and failures", async () => {
    expect(await removeMember({ orgId, userId: other }, actor("owner"), { repo: fakeRepo({ findRole: vi.fn(async () => null) }) })).toEqual({ ok: false, reason: "not_found" });

    const last = fakeRepo({ findRole: vi.fn(async () => "owner" as OrgRole), remove: vi.fn(async () => ({ removed: false, error: { message: "last_owner" } })) });
    expect(await removeMember({ orgId, userId: other }, actor("owner"), { repo: last })).toEqual({ ok: false, reason: "last_owner" });

    const broken = fakeRepo({ remove: vi.fn(async () => ({ removed: false, error: { message: "boom" } })) });
    expect(await removeMember({ orgId, userId: other }, actor("owner"), { repo: broken })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("rejects a malformed user id", async () => {
    expect(await removeMember({ orgId, userId: "nope" }, actor("owner"), { repo: fakeRepo() })).toEqual({ ok: false, reason: "invalid_input" });
  });
});

describe("leaveOrganization", () => {
  it("removes the caller themselves, whatever their role", async () => {
    for (const role of ["owner", "admin", "approver", "member"] as const) {
      const repo = fakeRepo({ findRole: vi.fn(async () => role) });
      expect(await leaveOrganization({ orgId }, actor(role), { repo }), role).toEqual({ ok: true });
      expect(repo.remove).toHaveBeenCalledWith(orgId, me);
    }
  });

  it("blocks the last owner with an explanation", async () => {
    const repo = fakeRepo({ findRole: vi.fn(async () => "owner" as OrgRole), remove: vi.fn(async () => ({ removed: false, error: { message: "last_owner" } })) });
    expect(await leaveOrganization({ orgId }, actor("owner"), { repo })).toEqual({ ok: false, reason: "last_owner" });
  });
});

// Issue #28: outages, posting the current role, and why a leave failed.
describe("when the database cannot be reached", () => {
  const down = () => {
    throw new Error("Could not load member: fetch failed");
  };

  it("change role, remove and leave answer unavailable instead of throwing", async () => {
    const repo = fakeRepo({ findRole: vi.fn(down), remove: vi.fn(down) });
    expect(await changeMemberRole({ orgId, userId: other, role: "admin" }, actor("owner"), { repo })).toEqual({ ok: false, reason: "unavailable" });
    expect(await removeMember({ orgId, userId: other }, actor("owner"), { repo })).toEqual({ ok: false, reason: "unavailable" });
    expect(await leaveOrganization({ orgId }, actor("member"), { repo })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("a write that throws is unavailable too, and nothing is reported as done", async () => {
    const repo = fakeRepo({ findRole: vi.fn(async () => "member" as OrgRole), changeRole: vi.fn(down) });
    expect(await changeMemberRole({ orgId, userId: other, role: "admin" }, actor("owner"), { repo })).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("posting a member's current role", () => {
  it.each<[OrgRole, OrgRole]>([
    ["member", "member"],
    ["approver", "member"],
    ["member", "approver"],
    ["admin", "owner"],
  ])("is refused for a %s when the target is a %s, as any change would be", async (actorRole, targetRole) => {
    const repo = fakeRepo({ findRole: vi.fn(async () => targetRole) });
    expect(await changeMemberRole({ orgId, userId: other, role: targetRole }, actor(actorRole), { repo })).toEqual({ ok: false, reason: "forbidden" });
    expect(repo.changeRole).not.toHaveBeenCalled();
  });

  it.each<[OrgRole, OrgRole]>([
    ["owner", "owner"],
    ["owner", "member"],
    ["admin", "approver"],
  ])("is done with nothing written for a %s who could change a %s", async (actorRole, targetRole) => {
    const repo = fakeRepo({ findRole: vi.fn(async () => targetRole) });
    expect(await changeMemberRole({ orgId, userId: other, role: targetRole }, actor(actorRole), { repo })).toEqual({ ok: true });
    expect(repo.changeRole).not.toHaveBeenCalled();
  });
});

describe("a leave that fails says why", () => {
  it("is not_found when the person is no longer a member", async () => {
    const repo = fakeRepo({ remove: vi.fn(async () => ({ removed: false, error: null })), findRole: vi.fn(async () => null) });
    expect(await leaveOrganization({ orgId }, actor("member"), { repo })).toEqual({ ok: false, reason: "not_found" });
  });

  it("is forbidden when the row is still there but the database did not delete it", async () => {
    const repo = fakeRepo({ remove: vi.fn(async () => ({ removed: false, error: null })), findRole: vi.fn(async () => "member" as OrgRole) });
    expect(await leaveOrganization({ orgId }, actor("member"), { repo })).toEqual({ ok: false, reason: "forbidden" });
  });

  it("is unavailable when the database answers with an unexpected error", async () => {
    const repo = fakeRepo({ remove: vi.fn(async () => ({ removed: false, error: { message: "connection reset" } })) });
    expect(await leaveOrganization({ orgId }, actor("member"), { repo })).toEqual({ ok: false, reason: "unavailable" });
    expect(repo.findRole).not.toHaveBeenCalled();
  });
});
