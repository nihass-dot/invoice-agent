import { z } from "zod";

/** Postgres counts characters, JavaScript counts UTF-16 units. Count characters so both agree. */
const charCount = (value: string) => Array.from(value).length;

export const createOrgSchema = z.object({
  name: z
    .string()
    .trim()
    .refine((name) => charCount(name) >= 2, "Name must be at least 2 characters.")
    .refine((name) => charCount(name) <= 60, "Name must be at most 60 characters."),
});

export type CreateOrgInput = z.infer<typeof createOrgSchema>;

/** The shape of every slug `create_organization` can produce (see the migration's CHECK). */
export const orgSlugSchema = z
  .string()
  .max(48)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
