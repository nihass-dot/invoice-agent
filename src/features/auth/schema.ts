import { z } from "zod";

/** Emails are trimmed and lowercased before validation so "A@B.com " and "a@b.com" are the same person. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

export const signInSchema = z.object({
  email: emailSchema,
});

export type SignInInput = z.infer<typeof signInSchema>;
