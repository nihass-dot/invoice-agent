import { createInvitationRepo } from "@/features/invitations/repo";
import { createInvitation } from "@/features/invitations/service";
import { createOrgRepo } from "@/features/organizations/repo";
import { createOrganization, type OrgRole } from "@/features/organizations/service";
import { createTestUser, type TestUser } from "./integration";

export type OrgFixture = {
  orgId: string;
  slug: string;
  owner: TestUser;
  admin: TestUser;
  approver: TestUser;
  member: TestUser;
  stranger: TestUser;
  strangerOrgId: string;
};

/** Creates an organization through the real RPC. */
export async function makeOrg(user: TestUser, name: string) {
  const result = await createOrganization({ name }, { repo: createOrgRepo(user.client) });
  if (!result.ok) throw new Error(`Could not create ${name}: ${result.reason}`);
  return result.org;
}

/** Invites `user` as `role` and has them accept, through the real flow. */
export async function addMember(owner: TestUser, orgId: string, user: TestUser, role: OrgRole) {
  const invited = await createInvitation({ orgId, email: user.email, role }, "owner", {
    repo: createInvitationRepo(owner.client),
    appUrl: "http://localhost:3000",
  });
  if (!invited.ok) throw new Error(`Could not invite ${user.email} as ${role}: ${invited.reason}`);

  const token = invited.link.split("/invite/")[1];
  const { error } = await user.client.rpc("accept_invitation", { invitation_token: token });
  if (error) throw new Error(`${user.email} could not accept: ${error.message}`);
}

/**
 * An organization with one person in each role, plus a stranger who owns a different organization.
 * Everyone signs in and joins through the real flows, so row security applies to every call.
 */
export async function createOrgFixture(label: string): Promise<OrgFixture> {
  const [owner, admin, approver, member, stranger] = await Promise.all(
    ["owner", "admin", "approver", "member", "stranger"].map((role) => createTestUser(`${label}-${role}`)),
  );
  const tag = Math.random().toString(36).slice(2, 8);
  const org = await makeOrg(owner, `${label} Org ${tag}`);
  const strangerOrg = await makeOrg(stranger, `${label} Other ${tag}`);

  await addMember(owner, org.id, admin, "admin");
  await addMember(owner, org.id, approver, "approver");
  await addMember(owner, org.id, member, "member");

  return { orgId: org.id, slug: org.slug, owner, admin, approver, member, stranger, strangerOrgId: strangerOrg.id };
}
