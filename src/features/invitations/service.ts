import type { OrgRole } from "@/features/organizations/service";
import { canInviteRole, canManageInvitations } from "./permissions";
import { createInvitationSchema, revokeInvitationSchema } from "./schema";
import { generateInvitationToken, hashInvitationToken } from "./token";

export type InvitationSummary = { id: string; email: string; role: OrgRole; expiresAt: string };
export type PendingInvitation = InvitationSummary & { createdAt: string };

/** What the service needs from the data layer. Implemented in repo.ts, faked in tests. */
export interface InvitationRepo {
  /** Calls `create_invitation`. It receives the token HASH, never the token. */
  create(input: {
    orgId: string;
    email: string;
    role: OrgRole;
    tokenHash: string;
  }): Promise<{ invitation: InvitationSummary | null; error: { message?: string } | null }>;
  /** Unaccepted, unrevoked invitations (expired ones included, flagged by `expiresAt`). Throws on DB errors. */
  listPending(orgId: string): Promise<PendingInvitation[]>;
  revoke(
    orgId: string,
    invitationId: string,
  ): Promise<{ revoked: boolean; error: { message?: string } | null }>;
}

export type CreateInvitationResult =
  | { ok: true; invitation: InvitationSummary; link: string }
  | {
      ok: false;
      reason: "invalid_input" | "forbidden" | "already_member" | "not_authenticated" | "unavailable";
    };

/**
 * Creates an invitation and returns the one-time link. The raw token exists only in this function
 * and in the returned link: the repo and the database see its hash. Never log the token or link.
 *
 * `actorRole` is the caller's verified role in the organization (looked up by the action); the
 * database checks it again.
 */
export async function createInvitation(
  input: { orgId: unknown; email: unknown; role: unknown },
  actorRole: OrgRole,
  deps: { repo: InvitationRepo; appUrl: string; generateToken?: () => string },
): Promise<CreateInvitationResult> {
  const parsed = createInvitationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_input" };
  if (!canInviteRole(actorRole, parsed.data.role)) return { ok: false, reason: "forbidden" };

  const token = (deps.generateToken ?? generateInvitationToken)();
  const { invitation, error } = await deps.repo.create({
    ...parsed.data,
    tokenHash: hashInvitationToken(token),
  });

  if (error) {
    // The database raises stable message codes (see the create_invitation migration).
    switch (error.message) {
      case "forbidden":
        return { ok: false, reason: "forbidden" };
      case "already_member":
        return { ok: false, reason: "already_member" };
      case "invalid_email":
        return { ok: false, reason: "invalid_input" };
      case "not_authenticated":
        return { ok: false, reason: "not_authenticated" };
      default:
        return { ok: false, reason: "unavailable" };
    }
  }
  if (!invitation) return { ok: false, reason: "unavailable" };

  const origin = new URL(deps.appUrl).origin;
  return { ok: true, invitation, link: `${origin}/invite/${token}` };
}

export async function listPendingInvitations(
  input: { orgId: string },
  deps: { repo: InvitationRepo },
): Promise<PendingInvitation[]> {
  return deps.repo.listPending(input.orgId);
}

export type RevokeInvitationResult =
  | { ok: true }
  | { ok: false; reason: "forbidden" | "not_found" | "unavailable" };

export async function revokeInvitation(
  input: { orgId: string; invitationId: unknown },
  actorRole: OrgRole,
  deps: { repo: InvitationRepo },
): Promise<RevokeInvitationResult> {
  if (!canManageInvitations(actorRole)) return { ok: false, reason: "forbidden" };
  const parsed = revokeInvitationSchema.safeParse({ invitationId: input.invitationId });
  if (!parsed.success) return { ok: false, reason: "not_found" };

  const { revoked, error } = await deps.repo.revoke(input.orgId, parsed.data.invitationId);
  if (error) return { ok: false, reason: "unavailable" };
  // Nothing updated: it does not exist, was already accepted or revoked, or RLS hid it (for
  // example an admin revoking an owner invitation). The three cases look the same on purpose.
  return revoked ? { ok: true } : { ok: false, reason: "not_found" };
}
