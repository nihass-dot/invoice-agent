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
 * Server-only settings (never `NEXT_PUBLIC_`, so Next.js never inlines them in the browser bundle). Optional: the app
 * runs without them and extraction then reports the agent as unavailable (spec 003). Read them only through
 * `getServerEnv()`, and only from server code (`features/extractions/agent-client.ts` is the one user of the token).
 */
const serverEnvSchema = z.object({
  AGENT_SERVICE_URL: z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.username === "" && url.password === "";
      } catch {
        return true; // not a URL at all: the check above already reports that
      }
    }, "must not contain a user name or password")
    .optional(),
  // The agent refuses a secret shorter than 32 characters at startup, so a shorter one here can never work.
  AGENT_SERVICE_TOKEN: z
    .string()
    .min(32)
    .regex(/^[\x21-\x7e]+$/, "must be printable ASCII without spaces")
    .optional(),
  // Spec 008: the Redis behind request limits and idempotency keys (Upstash's TLS URL, a local or in-cluster Redis).
  // Optional: without it requests are not rate limited, and the database limits still apply.
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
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
    AGENT_SERVICE_URL: process.env.AGENT_SERVICE_URL,
    AGENT_SERVICE_TOKEN: process.env.AGENT_SERVICE_TOKEN,
    REDIS_URL: process.env.REDIS_URL,
  });
  return cachedServer;
}
