// Spec 007: the cleanup job's environment, validated at the boundary. This file and the cleanup workflow are the only
// places the service-role key is read (a guardrail test enforces it). The web app never sees it.
import { z } from "zod";

const schema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

export type CleanupEnv = z.infer<typeof schema>;

/** The job's settings, or the names of the ones missing or invalid (never their values). */
export function readCleanupEnv(source: Record<string, string | undefined> = process.env):
  | { ok: true; env: CleanupEnv }
  | { ok: false; missing: string[] } {
  const parsed = schema.safeParse({
    SUPABASE_URL: source.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: source.SUPABASE_SERVICE_ROLE_KEY,
  });
  if (parsed.success) return { ok: true, env: parsed.data };
  return { ok: false, missing: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))] };
}
