// The bridge's settings, validated once. The only file here that reads the environment (a guardrail test enforces it).
import { z } from "zod";

const httpUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  if (!URL.canParse(value)) return true; // reported by the check above
  const url = new URL(value);
  return url.username === "" && url.password === "";
}, "must not contain a user name or password");

const MAIL_SETTINGS = ["BRIDGE_MAIL_API_KEY", "BRIDGE_MAIL_FROM", "BRIDGE_APP_URL"] as const;

const schema = z.object({
  SUPABASE_URL: httpUrl,
  // Can do anything in the database. It stays in this process and goes only to src/db.ts (ADR 0007).
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  AGENT_SERVICE_URL: httpUrl,
  // The agent refuses a shorter secret at startup, so a shorter one could never work.
  AGENT_SERVICE_TOKEN: z.string().min(32).regex(/^[\x21-\x7e]+$/),
  BRIDGE_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
  BRIDGE_RECONCILE_MS: z.coerce.number().int().min(100).max(3_600_000).default(300_000),
  // Not on the internet: the bridge and Temporal share a private network. Its history holds ids and fixed words only.
  TEMPORAL_ADDRESS: z.string().regex(/^[a-z0-9.-]+:\d{1,5}$/i),
  TEMPORAL_NAMESPACE: z.string().regex(/^[a-z0-9._-]+$/i).default("default"),
  // Makes the workflow's waits shorter in tests and demos. Never in production: a deadline there means what it says.
  WORKFLOW_TIME_SCALE: z.coerce.number().positive().max(1).default(1),
  // Called about once a minute while the bridge works. Leave empty to have no outside monitor.
  BRIDGE_PING_URL: httpUrl.optional(),
  // Email reminders (spec 004 rule 25). All three, or none to send nothing.
  BRIDGE_MAIL_API_KEY: z.string().regex(/^[\x21-\x7e]+$/).optional(),
  BRIDGE_MAIL_FROM: z.email().optional(),
  BRIDGE_APP_URL: httpUrl.optional(),
  BRIDGE_MAIL_DAILY_CAP: z.coerce.number().int().min(1).max(100_000).default(200),
  // Where to leave the files that the container's health check looks at (heartbeat.ts). Not set: no files.
  BRIDGE_HEARTBEAT_DIR: z.string().regex(/^\//).optional(),
  // The prepared workflow code (bundle.ts). The image sets it. Not set: prepared from the source at the start.
  BRIDGE_WORKFLOW_BUNDLE: z.string().regex(/^\//).optional(),
  NODE_ENV: z.string().optional(),
}).refine((env) => env.NODE_ENV !== "production" || env.WORKFLOW_TIME_SCALE === 1, { path: ["WORKFLOW_TIME_SCALE"] })
  .superRefine((env, context) => {
    const missing = MAIL_SETTINGS.filter((name) => env[name] === undefined);
    if (missing.length === MAIL_SETTINGS.length) return;
    for (const name of missing) context.addIssue({ code: "custom", path: [name], message: "needed for email reminders" });
  });

export type Config = {
  supabase: { url: string; serviceRoleKey: string };
  agent: { url: string; token: string };
  temporal: { address: string; namespace: string };
  pollMs: number;
  reconcileMs: number;
  timeScale: number;
  pingUrl?: string;
  mail?: { apiKey: string; from: string; appUrl: string; dailyCap: number };
  heartbeatDir?: string;
  workflowBundle?: string;
};

/** The settings, or the names of the missing or invalid ones. Never their values. */
export function readConfig(
  source: Record<string, string | undefined> = process.env,
): { ok: true; config: Config } | { ok: false; problems: string[] } {
  // A blank line in an env file means "not set".
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(source).filter(([, value]) => value !== "")));
  if (!parsed.success) return { ok: false, problems: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))] };
  const env = parsed.data;
  const { BRIDGE_MAIL_API_KEY: apiKey, BRIDGE_MAIL_FROM: from, BRIDGE_APP_URL: appUrl } = env;
  return {
    ok: true,
    config: {
      supabase: { url: env.SUPABASE_URL, serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY },
      agent: { url: env.AGENT_SERVICE_URL, token: env.AGENT_SERVICE_TOKEN },
      temporal: { address: env.TEMPORAL_ADDRESS, namespace: env.TEMPORAL_NAMESPACE },
      pollMs: env.BRIDGE_POLL_MS,
      reconcileMs: env.BRIDGE_RECONCILE_MS,
      timeScale: env.WORKFLOW_TIME_SCALE,
      pingUrl: env.BRIDGE_PING_URL,
      mail: apiKey && from && appUrl ? { apiKey, from, appUrl, dailyCap: env.BRIDGE_MAIL_DAILY_CAP } : undefined,
      heartbeatDir: env.BRIDGE_HEARTBEAT_DIR,
      workflowBundle: env.BRIDGE_WORKFLOW_BUNDLE,
    },
  };
}
