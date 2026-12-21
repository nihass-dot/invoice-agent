import { z } from "zod";

/**
 * Environment variables are validated once, in one place. Importing `getEnv()` is the only way
 * the rest of the app reads configuration. Never read `process.env` elsewhere.
 *
 * Only public (browser-safe) values live here in T1. The Supabase service-role key is
 * intentionally NOT part of this schema: it must never be reachable from request paths
 * that act for a user (see docs/constitution.md).
 */
const envSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  NEXT_PUBLIC_APP_URL: z.url(),
});

export type Env = z.infer<typeof envSchema>;

/** Pure and testable: validates a plain object. Throws a readable error listing every problem. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(
      `Invalid environment variables:\n${problems}\nSee .env.example for the expected values.`,
    );
  }
  return result.data;
}

let cached: Env | undefined;

/**
 * Reads and validates the real environment on first use.
 * NEXT_PUBLIC_* values must be referenced statically so Next.js can inline them in the browser bundle.
 */
export function getEnv(): Env {
  cached ??= parseEnv({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  });
  return cached;
}
