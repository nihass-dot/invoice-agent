import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db/database.types";
import { createOrgRepo } from "@/features/organizations/repo";
import { listMyOrganizations, type OrgRole } from "@/features/organizations/service";
import { addMember, createOrgFixture, makeOrg, type OrgFixture } from "@/test/fixtures";
import { createTestUser, type TestUser } from "@/test/integration";
import { createMemberRepo } from "./repo";
import { changeMemberRole, leaveOrganization, listMembers, removeMember } from "./service";

// Integration tests: the real service and repo code against the local Supabase stack, acting as real
// signed-in users, so Row Level Security and the last-owner trigger are in play.
// Run with `npm run db:start` first, then `npm run test:integration`.

let f: OrgFixture;
const repoFor = (user: TestUser) => createMemberRepo(user.client);
const as = (user: TestUser, role: OrgRole) => ({ userId: user.userId, role });

beforeAll(async () => {
  f = await createOrgFixture("members");
});

describe("the roster", () => {
  it("shows every member, with emails, to any member", async () => {
    for (const viewer of [f.owner, f.admin, f.approver, f.member]) {
      const roster = await listMembers({ orgId: f.orgId }, { repo: repoFor(viewer) });
      expect(roster.map((m) => [m.email, m.role])).toEqual([
        [f.owner.email, "owner"],
        [f.admin.email, "admin"],
        [f.approver.email, "approver"],
        [f.member.email, "member"],
      ]);
    }
  });

  it("is closed to people outside the organization", async () => {
    await expect(listMembers({ orgId: f.orgId }, { repo: repoFor(f.stranger) })).rejects.toThrow(/forbidden/);
  });
});

describe("changing roles", () => {
  it("lets an owner promote and demote, and an admin work below owner", async () => {
    const dep = { repo: repoFor(f.owner) };
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.member.userId, role: "approver" }, as(f.owner, "owner"), dep)).toEqual({ ok: true });
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.member.userId, role: "member" }, as(f.owner, "owner"), dep)).toEqual({ ok: true });

    const adminDep = { repo: repoFor(f.admin) };
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.approver.userId, role: "member" }, as(f.admin, "admin"), adminDep)).toEqual({ ok: true });
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.approver.userId, role: "approver" }, as(f.admin, "admin"), adminDep)).toEqual({ ok: true });
  });

  it("blocks an admin from granting owner or touching an owner (service)", async () => {
    const dep = { repo: repoFor(f.admin) };
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.member.userId, role: "owner" }, as(f.admin, "admin"), dep)).toEqual({ ok: false, reason: "forbidden" });
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.owner.userId, role: "member" }, as(f.admin, "admin"), dep)).toEqual({ ok: false, reason: "forbidden" });
  });

  it("blocks the same things in the database when the service is bypassed", async () => {
    // Granting owner: the row passes the USING filter but fails WITH CHECK, so it is an error.
    const promote = await repoFor(f.admin).changeRole(f.orgId, f.member.userId, "owner");
    expect(promote.changed).toBe(false);
    expect(promote.error).not.toBeNull();
    // Touching an owner: the owner's row is invisible to the update, so nothing changes.
    const demote = await repoFor(f.admin).changeRole(f.orgId, f.owner.userId, "member");
    expect(demote).toEqual({ changed: false, error: null });
  });

  it("never lets approvers or members change a role, in the service or the database", async () => {
    for (const [user, role] of [[f.approver, "approver"], [f.member, "member"]] as const) {
      const result = await changeMemberRole({ orgId: f.orgId, userId: f.member.userId, role: "admin" }, as(user, role), { repo: repoFor(user) });
      expect(result).toEqual({ ok: false, reason: "forbidden" });
      const direct = await repoFor(user).changeRole(f.orgId, f.member.userId, "admin");
      expect(direct.changed).toBe(false);
    }
    // Nothing moved.
    const roster = await listMembers({ orgId: f.orgId }, { repo: repoFor(f.owner) });
    expect(roster.find((m) => m.userId === f.member.userId)?.role).toBe("member");
  });

  it("gives a stranger no power over another organization", async () => {
    const direct = await repoFor(f.stranger).changeRole(f.orgId, f.member.userId, "admin");
    expect(direct.changed).toBe(false);
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.member.userId, role: "admin" }, as(f.stranger, "owner"), { repo: repoFor(f.stranger) })).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("the last owner", () => {
  it("cannot demote themselves, remove themselves or leave", async () => {
    const dep = { repo: repoFor(f.owner) };
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.owner.userId, role: "admin" }, as(f.owner, "owner"), dep)).toEqual({ ok: false, reason: "last_owner" });
    expect(await removeMember({ orgId: f.orgId, userId: f.owner.userId }, as(f.owner, "owner"), dep)).toEqual({ ok: false, reason: "last_owner" });
    expect(await leaveOrganization({ orgId: f.orgId }, as(f.owner, "owner"), dep)).toEqual({ ok: false, reason: "last_owner" });

    const roster = await listMembers({ orgId: f.orgId }, dep);
    expect(roster[0]).toMatchObject({ email: f.owner.email, role: "owner" });
  });
});

describe("removing and leaving", () => {
  it("blocks an admin from removing an owner, and members from removing anyone", async () => {
    expect(await removeMember({ orgId: f.orgId, userId: f.owner.userId }, as(f.admin, "admin"), { repo: repoFor(f.admin) })).toEqual({ ok: false, reason: "forbidden" });
    expect(await removeMember({ orgId: f.orgId, userId: f.admin.userId }, as(f.member, "member"), { repo: repoFor(f.member) })).toEqual({ ok: false, reason: "forbidden" });

    // And in the database, bypassing the service.
    expect(await repoFor(f.admin).remove(f.orgId, f.owner.userId)).toEqual({ removed: false, error: null });
    expect(await repoFor(f.member).remove(f.orgId, f.admin.userId)).toEqual({ removed: false, error: null });
    expect(await repoFor(f.stranger).remove(f.orgId, f.member.userId)).toEqual({ removed: false, error: null });
  });

  it("lets an admin remove a member, who then loses access", async () => {
    const extra = await createTestUser("removable");
    await addMember(f.owner, f.orgId, extra, "member");
    expect(await listMembers({ orgId: f.orgId }, { repo: repoFor(extra) })).toHaveLength(5);

    expect(await removeMember({ orgId: f.orgId, userId: extra.userId }, as(f.admin, "admin"), { repo: repoFor(f.admin) })).toEqual({ ok: true });
    await expect(listMembers({ orgId: f.orgId }, { repo: repoFor(extra) })).rejects.toThrow(/forbidden/);
  });

  it("lets a member leave", async () => {
    const leaver = await createTestUser("leaver");
    await addMember(f.owner, f.orgId, leaver, "approver");
    expect(await leaveOrganization({ orgId: f.orgId }, as(leaver, "approver"), { repo: repoFor(leaver) })).toEqual({ ok: true });
    await expect(listMembers({ orgId: f.orgId }, { repo: repoFor(leaver) })).rejects.toThrow(/forbidden/);
  });

  // Issue #28: a failed leave says why.
  it("tells someone who already left that they are no longer a member", async () => {
    const leaver = await createTestUser("twice");
    await addMember(f.owner, f.orgId, leaver, "member");
    const dep = { repo: repoFor(leaver) };
    expect(await leaveOrganization({ orgId: f.orgId }, as(leaver, "member"), dep)).toEqual({ ok: true });
    expect(await leaveOrganization({ orgId: f.orgId }, as(leaver, "member"), dep)).toEqual({ ok: false, reason: "not_found" });
  });

  it("answers unavailable, not 'no permission', when the database cannot be reached", async () => {
    const leaver = await createTestUser("offline");
    await addMember(f.owner, f.orgId, leaver, "member");
    const offline = createMemberRepo(createClient<Database>("http://127.0.0.1:9", "unused-publishable-key", { auth: { persistSession: false } }));
    expect(await leaveOrganization({ orgId: f.orgId }, as(leaver, "member"), { repo: offline })).toEqual({ ok: false, reason: "unavailable" });
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.member.userId, role: "approver" }, as(f.owner, "owner"), { repo: offline })).toEqual({ ok: false, reason: "unavailable" });
    // Still a member: nothing happened.
    expect((await listMembers({ orgId: f.orgId }, { repo: repoFor(f.owner) })).some((m) => m.userId === leaver.userId)).toBe(true);
  });
});

describe("posting a member's current role (issue #28)", () => {
  it("is refused for a plain member and done without a change for an owner", async () => {
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.approver.userId, role: "approver" }, as(f.member, "member"), { repo: repoFor(f.member) })).toEqual({ ok: false, reason: "forbidden" });
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.approver.userId, role: "approver" }, as(f.owner, "owner"), { repo: repoFor(f.owner) })).toEqual({ ok: true });
  });
});

describe("the organization switcher", () => {
  it("lists only the caller's own organizations, sorted by name", async () => {
    const mine = await makeOrg(f.member, "Aardvark Holdings");
    const orgs = await listMyOrganizations({ userId: f.member.userId }, { repo: createOrgRepo(f.member.client) });
    expect(orgs.map((entry) => entry.org.id).sort()).toEqual([f.orgId, mine.id].sort());
    expect(orgs[0].org.name).toBe("Aardvark Holdings");
    expect(orgs.find((entry) => entry.org.id === f.orgId)?.role).toBe("member");

    // The stranger sees their own organization and none of the above.
    const strangerOrgs = await listMyOrganizations({ userId: f.stranger.userId }, { repo: createOrgRepo(f.stranger.client) });
    expect(strangerOrgs.map((entry) => entry.org.id)).toEqual([f.strangerOrgId]);
  });
});

describe("ownership handover", () => {
  it("lets the last owner leave once someone else is an owner", async () => {
    expect(await changeMemberRole({ orgId: f.orgId, userId: f.admin.userId, role: "owner" }, as(f.owner, "owner"), { repo: repoFor(f.owner) })).toEqual({ ok: true });
    expect(await leaveOrganization({ orgId: f.orgId }, as(f.owner, "owner"), { repo: repoFor(f.owner) })).toEqual({ ok: true });

    const roster = await listMembers({ orgId: f.orgId }, { repo: repoFor(f.admin) });
    expect(roster[0]).toMatchObject({ email: f.admin.email, role: "owner" });
    await expect(listMembers({ orgId: f.orgId }, { repo: repoFor(f.owner) })).rejects.toThrow(/forbidden/);
  });
});
