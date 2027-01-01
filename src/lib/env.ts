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

/**
 * Server-only settings (never `NEXT_PUBLIC_`, so Next.js never inlines them in the browser bundle). Optional. Read them
 * only through `getServerEnv()`, and only from server code. The agent service's address and secret are not here: only
 * the bridge has them (ADR 0007).
 */
const serverEnvSchema = z.object({
  // Spec 008: the Redis behind request limits and idempotency keys (Upstash's TLS URL, a local or in-cluster Redis).
  // Optional: without it requests are not rate limited, and the database limits still apply.
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  // Spec 008: the request header in which our own proxy writes the visitor's address (Traefik: `x-real-ip`). Set it only
  // when every request passes that proxy, since a visitor can send any header. Without it there is no limit per address.
  CLIENT_ADDRESS_HEADER: z.string().regex(/^[A-Za-z][A-Za-z0-9-]*$/).optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Pure and testable. An empty string counts as "not set" (a blank line in `.env.local`). */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== ""));
  const result = serverEnvSchema.safeParse(cleaned);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid server environment variables:\n${problems}\nSee .env.example for the expected values.`);
  }
  return result.data;
}

let cachedServer: ServerEnv | undefined;

export function getServerEnv(): ServerEnv {
  cachedServer ??= parseServerEnv({
    REDIS_URL: process.env.REDIS_URL,
    CLIENT_ADDRESS_HEADER: process.env.CLIENT_ADDRESS_HEADER,
  });
  return cachedServer;
}
