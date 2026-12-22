import type { OrgRole } from "@/features/organizations/service";

/** State shared between the create-invitation action and its form (not a "use server" file). */
export type CreateInvitationState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "created"; link: string; email: string; role: OrgRole; expiresAt: string };

export const initialCreateInvitationState: CreateInvitationState = { status: "idle" };

export type RevokeInvitationState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "revoked" };

export const initialRevokeInvitationState: RevokeInvitationState = { status: "idle" };

export type AcceptInvitationState =
  | { status: "idle" }
  | { status: "error"; message: string };

export const initialAcceptInvitationState: AcceptInvitationState = { status: "idle" };
