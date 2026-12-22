import { z } from "zod";
import { emailSchema } from "@/features/auth/schema";
import { Constants } from "@/lib/db/database.types";

export const orgRoleSchema = z.enum(Constants.public.Enums.org_role);

export const createInvitationSchema = z.object({
  orgId: z.uuid(),
  email: emailSchema,
  role: orgRoleSchema,
});

export const revokeInvitationSchema = z.object({
  invitationId: z.uuid(),
});

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

/**
 * The token in an invitation link: base64url, and the plan requires at least 32 characters. This
 * app generates 43. Anything else cannot be a real token, so it never reaches the database.
 */
export const acceptInvitationSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
});
