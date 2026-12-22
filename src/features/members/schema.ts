import { z } from "zod";
import { orgRoleSchema } from "@/features/invitations/schema";

export const changeRoleSchema = z.object({
  orgId: z.uuid(),
  userId: z.uuid(),
  role: orgRoleSchema,
});

export const removeMemberSchema = z.object({
  orgId: z.uuid(),
  userId: z.uuid(),
});
