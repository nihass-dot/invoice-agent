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
