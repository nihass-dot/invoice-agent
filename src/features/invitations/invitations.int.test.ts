import { beforeAll, describe, expect, it } from "vitest";
import { createOrgRepo } from "@/features/organizations/repo";
import { createOrganization, type OrgRole } from "@/features/organizations/service";
import { createTestUser, type TestUser } from "@/test/integration";
import { createInvitationRepo } from "./repo";
import { acceptInvitation, createInvitation, listPendingInvitations, revokeInvitation } from "./service";
import { generateInvitationToken, hashInvitationToken } from "./token";

// Integration tests: the real service and repo code against the local Supabase stack, acting as
// real signed-in users, so Row Level Security and the create_invitation function are in play.
// Run with `npm run db:start` first, then `npm run test:integration`.

const appUrl = "http://localhost:3000";
const tokenFromLink = (link: string) => link.split("/invite/")[1];

let owner: TestUser;
let admin: TestUser;
let approver: TestUser;
let member: TestUser;
let stranger: TestUser;
let orgId: string;
let strangerOrgId: string;

const repoFor = (user: TestUser) => createInvitationRepo(user.client);

async function invite(actor: TestUser, actorRole: OrgRole, email: string, role: OrgRole, id = orgId) {
  return createInvitation({ orgId: id, email, role }, actorRole, { repo: repoFor(actor), appUrl });
}

async function mustInvite(actor: TestUser, actorRole: OrgRole, email: string, role: OrgRole) {
  const result = await invite(actor, actorRole, email, role);
  if (!result.ok) throw new Error(`Expected the invitation to succeed, got ${result.reason}`);
  return result;
}

/** The invitee opens their link: the raw token goes to the database, which hashes it itself. */
function acceptWith(user: TestUser, link: string) {
  return user.client.rpc("accept_invitation", { invitation_token: tokenFromLink(link) });
}

async function makeOrg(user: TestUser, name: string) {
  const result = await createOrganization({ name }, { repo: createOrgRepo(user.client) });
  if (!result.ok) throw new Error(`Could not create ${name}: ${result.reason}`);
  return result.org.id;
}

beforeAll(async () => {
  [owner, admin, approver, member, stranger] = await Promise.all(
    ["owner", "admin", "approver", "member", "stranger"].map(createTestUser),
  );
  const tag = Math.random().toString(36).slice(2, 8);
  orgId = await makeOrg(owner, `Int Org ${tag}`);
  strangerOrgId = await makeOrg(stranger, `Other Org ${tag}`);

  // Everyone joins through the real flow: invitation link, then accept as the invited user.
  for (const [user, role] of [
    [admin, "admin"],
    [approver, "approver"],
    [member, "member"],
  ] as const) {
    const { link } = await mustInvite(owner, "owner", user.email, role);
    const accepted = await acceptWith(user, link);
    expect(accepted.error, `${role} accepting`).toBeNull();
    expect(accepted.data?.role).toBe(role);
  }
});

describe("creating an invitation", () => {
  it("returns a one-time link whose token the database accepts (Node and SQL hashes agree)", async () => {
    const invitee = await createTestUser("hash-check");
    const { link, invitation } = await mustInvite(owner, "owner", invitee.email, "member");

    expect(link).toMatch(/^http:\/\/localhost:3000\/invite\/[A-Za-z0-9_-]{43}$/);
    expect(invitation.email).toBe(invitee.email);

    // accept_invitation hashes the raw token in SQL and looks it up by that hash. It can only find
    // this invitation if sha256 in Node and in Postgres produce the same hex string.
    const accepted = await acceptWith(invitee, link);
    expect(accepted.error).toBeNull();
    expect(accepted.data).toMatchObject({ org_id: orgId, user_id: invitee.userId, role: "member" });
  });

  it("expires in 7 days and appears in the pending list without any token material", async () => {
    const email = `pending-${Date.now()}@example.com`;
    const { invitation } = await mustInvite(owner, "owner", email, "approver");

    const days = (new Date(invitation.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);

    const pending = await listPendingInvitations({ orgId }, { repo: repoFor(owner) });
    const row = pending.find((p) => p.id === invitation.id);
    expect(row).toBeDefined();
    expect(Object.keys(row!).sort()).toEqual(["createdAt", "email", "expiresAt", "id", "role"]);
  });

  it("stores only the hash: clients cannot read the token_hash column at all", async () => {
    const { error } = await owner.client.from("invitations").select("token_hash").limit(1);
    expect(error?.code).toBe("42501"); // permission denied for table/column
  });

  it("normalizes the email", async () => {
    const result = await mustInvite(owner, "owner", "  MiXeD.Case@Example.COM ", "member");
    expect(result.invitation.email).toBe("mixed.case@example.com");
  });

  it("refuses an existing member, whatever the letter case", async () => {
    const result = await invite(owner, "owner", member.email.toUpperCase(), "member");
    expect(result).toEqual({ ok: false, reason: "already_member" });
  });

  it("replaces an earlier invitation for the same email: only the newest link works", async () => {
    const invitee = await createTestUser("replace");
    const first = await mustInvite(owner, "owner", invitee.email, "member");
    const second = await mustInvite(owner, "owner", invitee.email, "admin");

    const old = await acceptWith(invitee, first.link);
    expect(old.error?.message).toBe("invitation_revoked");

    const fresh = await acceptWith(invitee, second.link);
    expect(fresh.error).toBeNull();
    expect(fresh.data?.role).toBe("admin");
  });
});

describe("who may invite (enforced by the database, not only by the service)", () => {
  // These call the repo directly, as if a bug let a forbidden request past the service.
  const hash = () => hashInvitationToken(generateInvitationToken());

  it("rejects members and approvers", async () => {
    for (const user of [member, approver]) {
      const { invitation, error } = await repoFor(user).create({
        orgId, email: "nope@example.com", role: "member", tokenHash: hash(),
      });
      expect(invitation).toBeNull();
      expect(error?.message).toBe("forbidden");
    }
  });

  it("lets an admin invite below owner but not an owner", async () => {
    const ok = await invite(admin, "admin", `by-admin-${Date.now()}@example.com`, "approver");
    expect(ok.ok).toBe(true);

    const { error } = await repoFor(admin).create({
      orgId, email: "owner-attempt@example.com", role: "owner", tokenHash: hash(),
    });
    expect(error?.message).toBe("forbidden");
  });

  it("does not let an admin replace a pending owner invitation, which would revoke it", async () => {
    const email = `owner-pending-${Date.now()}@example.com`;
    const original = await mustInvite(owner, "owner", email, "owner");

    const attempt = await repoFor(admin).create({
      orgId, email, role: "member", tokenHash: hash(),
    });
    expect(attempt.error?.message).toBe("forbidden");

    const rows = await listPendingInvitations({ orgId }, { repo: repoFor(owner) });
    expect(rows.find((row) => row.email === email)).toMatchObject({ id: original.invitation.id, role: "owner" });
  });

  it("lets an owner invite an owner", async () => {
    expect((await invite(owner, "owner", `co-${Date.now()}@example.com`, "owner")).ok).toBe(true);
  });

  it("blocks the service before the database for roles that cannot invite", async () => {
    expect(await invite(member, "member", "x@example.com", "member")).toEqual({ ok: false, reason: "forbidden" });
    expect(await invite(admin, "admin", "x@example.com", "owner")).toEqual({ ok: false, reason: "forbidden" });
  });

  it("gives a stranger no power over another organization", async () => {
    const { error } = await repoFor(stranger).create({
      orgId, email: "cross@example.com", role: "member", tokenHash: hash(),
    });
    expect(error?.message).toBe("forbidden");
    expect(await listPendingInvitations({ orgId }, { repo: repoFor(stranger) })).toEqual([]);
  });

  it("hides pending invitations from members and approvers", async () => {
    await mustInvite(owner, "owner", `hidden-${Date.now()}@example.com`, "member");
    for (const user of [member, approver]) {
      expect(await listPendingInvitations({ orgId }, { repo: repoFor(user) })).toEqual([]);
    }
  });
});

describe("revoking", () => {
  async function pendingId(email: string) {
    const rows = await listPendingInvitations({ orgId }, { repo: repoFor(owner) });
    return rows.find((row) => row.email === email)?.id;
  }

  it("lets an owner revoke, and the revoked link no longer works", async () => {
    const invitee = await createTestUser("revoked");
    const { link, invitation } = await mustInvite(owner, "owner", invitee.email, "member");

    expect(await revokeInvitation({ orgId, invitationId: invitation.id }, "owner", { repo: repoFor(owner) })).toEqual({ ok: true });
    expect(await pendingId(invitee.email)).toBeUndefined();

    const accepted = await acceptWith(invitee, link);
    expect(accepted.error?.message).toBe("invitation_revoked");

    // A second revoke finds nothing pending.
    expect(await revokeInvitation({ orgId, invitationId: invitation.id }, "owner", { repo: repoFor(owner) })).toEqual({ ok: false, reason: "not_found" });
  });

  it("does not let an admin revoke an owner invitation", async () => {
    const email = `owner-invite-${Date.now()}@example.com`;
    const { invitation } = await mustInvite(owner, "owner", email, "owner");

    const result = await revokeInvitation({ orgId, invitationId: invitation.id }, "admin", { repo: repoFor(admin) });
    expect(result).toEqual({ ok: false, reason: "not_found" }); // RLS hides it from the admin
    expect(await pendingId(email)).toBe(invitation.id);
  });

  it("does not let members, approvers or strangers revoke anything (even past the service)", async () => {
    const { invitation } = await mustInvite(owner, "owner", `keep-${Date.now()}@example.com`, "member");

    for (const user of [member, approver]) {
      expect(await revokeInvitation({ orgId, invitationId: invitation.id }, "member", { repo: repoFor(user) })).toEqual({ ok: false, reason: "forbidden" });
      const direct = await repoFor(user).revoke(orgId, invitation.id);
      expect(direct.revoked).toBe(false);
    }
    expect((await repoFor(stranger).revoke(orgId, invitation.id)).revoked).toBe(false);
    expect((await repoFor(stranger).revoke(strangerOrgId, invitation.id)).revoked).toBe(false);

    const rows = await listPendingInvitations({ orgId }, { repo: repoFor(owner) });
    expect(rows.some((row) => row.id === invitation.id)).toBe(true);
  });
});

describe("accepting an invitation", () => {
  const accept = (user: TestUser, link: string) =>
    acceptInvitation({ token: tokenFromLink(link) }, { repo: repoFor(user) });

  async function memberCount(userId: string) {
    // The owner can read the roster of the organization (RLS lets members see memberships).
    const { data, error } = await owner.client.from("memberships").select("user_id").eq("org_id", orgId).eq("user_id", userId);
    expect(error).toBeNull();
    return data?.length ?? 0;
  }

  it("lets the invited person join and tells the app where to go", async () => {
    const invitee = await createTestUser("accepts");
    const { link } = await mustInvite(owner, "owner", invitee.email, "approver");

    const result = await accept(invitee, link);
    expect(result).toMatchObject({ ok: true, role: "approver" });
    expect(result.ok && result.orgSlug).toMatch(/^int-org-/);
    expect(await memberCount(invitee.userId)).toBe(1);
  });

  it("refuses a different signed-in email, names only the domain, and creates no membership", async () => {
    const invited = await createTestUser("invited-one");
    const intruder = await createTestUser("intruder");
    const { link } = await mustInvite(owner, "owner", invited.email, "member");

    const result = await accept(intruder, link);
    expect(result).toEqual({ ok: false, reason: "wrong_email", domain: "example.com" });
    expect(JSON.stringify(result)).not.toContain(invited.email);
    expect(await memberCount(intruder.userId)).toBe(0);

    // The intruder did not use up the invitation: the real invitee can still accept.
    expect(await accept(invited, link)).toMatchObject({ ok: true });
  });

  it("refuses a used link and creates nothing twice", async () => {
    const invitee = await createTestUser("reuse");
    const { link } = await mustInvite(owner, "owner", invitee.email, "member");
    expect((await accept(invitee, link)).ok).toBe(true);

    expect(await accept(invitee, link)).toEqual({ ok: false, reason: "used" });
    expect(await memberCount(invitee.userId)).toBe(1);
  });

  it("refuses a revoked link", async () => {
    const invitee = await createTestUser("revoked-accept");
    const { link, invitation } = await mustInvite(owner, "owner", invitee.email, "member");
    await revokeInvitation({ orgId, invitationId: invitation.id }, "owner", { repo: repoFor(owner) });

    expect(await accept(invitee, link)).toEqual({ ok: false, reason: "revoked" });
    expect(await memberCount(invitee.userId)).toBe(0);
  });

  it("refuses an unknown or malformed token without revealing anything", async () => {
    const someone = await createTestUser("nobody");
    const unknown = `http://localhost:3000/invite/${generateInvitationToken()}`;
    expect(await accept(someone, unknown)).toEqual({ ok: false, reason: "not_found" });
    expect(await acceptInvitation({ token: "short" }, { repo: repoFor(someone) })).toEqual({ ok: false, reason: "invalid_link" });
    expect(await memberCount(someone.userId)).toBe(0);
  });
});
