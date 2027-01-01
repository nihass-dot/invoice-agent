// The demo scripts' settings. The only file here that reads the environment (a guardrail test enforces it).
// The demo is for the local Supabase stack only: any other address is refused before anything else happens.
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

/** A problem with words meant for the person at the terminal. Anything else that goes wrong is never printed as it is. */
export class DemoProblem extends Error {}

export type Stack = {
  url: string;
  publishableKey: string;
  /** Can do anything in the database. Used only in people.ts, never printed and never written to a file. */
  serviceRoleKey: string;
};

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

export function isLocalAddress(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return /^https?:$/.test(url.protocol) && LOCAL_HOSTS.has(url.hostname) && url.username === "" && url.password === "";
}

/** `from` says where the address came from. The address itself is not repeated. */
export function requireLocal(address: string, from: string): void {
  if (!isLocalAddress(address)) {
    throw new DemoProblem(`${from} is not an address on this computer (localhost or 127.0.0.1). The demo only runs against the local stack. Nothing was done.`);
  }
}

/** What `supabase status` knows about the local stack. */
async function askSupabase(): Promise<string> {
  try {
    return (await promisify(exec)("npx supabase status -o json")).stdout;
  } catch {
    throw new DemoProblem("The local Supabase stack does not answer. Start it with: npm run db:start");
  }
}

// Visible characters only: a key with a line break in it would end up in the error message of the HTTP client.
const key = z.string().regex(/^[\x21-\x7e]+$/);
const statusSchema = z.object({ API_URL: z.string(), PUBLISHABLE_KEY: key, SERVICE_ROLE_KEY: key });

/**
 * The local stack: from the environment when all of it is set there, otherwise from `supabase status`. An address in the
 * environment that is not this computer stops the script, even if that address would not have been used.
 */
export async function readStack(
  source: Record<string, string | undefined> = process.env,
  ask: () => Promise<string> = askSupabase,
): Promise<Stack> {
  const addresses = ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"].filter((name) => source[name]);
  for (const name of addresses) requireLocal(source[name]!, name);

  const given = statusSchema.safeParse({
    API_URL: addresses.length > 0 ? source[addresses[0]] : undefined,
    PUBLISHABLE_KEY: source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    SERVICE_ROLE_KEY: source.SUPABASE_SERVICE_ROLE_KEY,
  });
  const status = given.success ? given.data : parseStatus(await ask());
  requireLocal(status.API_URL, "The address from `supabase status`");
  return { url: status.API_URL, publishableKey: status.PUBLISHABLE_KEY, serviceRoleKey: status.SERVICE_ROLE_KEY };
}

function parseStatus(text: string) {
  try {
    return statusSchema.parse(JSON.parse(text));
  } catch {
    throw new DemoProblem("`supabase status` did not give the address and keys of the local stack. Try: npm run db:stop, then npm run db:start");
  }
}

/** The web app's settings for the local stack. Public values only: the service-role key never goes into a file. */
export function appSettings(stack: Stack): string {
  return [
    "# Written by `npm run demo:env` for the local stack. Never commit this file.",
    `NEXT_PUBLIC_SUPABASE_URL=${stack.url}`,
    `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${stack.publishableKey}`,
    "NEXT_PUBLIC_APP_URL=http://localhost:3000",
    "",
  ].join("\n");
}
