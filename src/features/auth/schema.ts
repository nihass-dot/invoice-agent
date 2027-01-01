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

/**
 * The code from the sign-in email. Supabase sends 6 digits here and lets a project choose up to 10. Spaces are dropped
 * because mail programs and people add them.
 */
export const signInCodeSchema = z.object({
  email: emailSchema,
  code: z
    .string()
    .max(40)
    .transform((value) => value.replace(/\s/g, ""))
    .pipe(z.string().regex(/^\d{6,10}$/)),
});

/** The one-time value in the link of the sign-in email. */
export const linkTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{20,200}$/);

export type SignInInput = z.infer<typeof signInSchema>;
