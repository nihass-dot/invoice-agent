import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import { getEnv } from "@/lib/env";
import { uniqueEmail, waitForMagicLink } from "./mailpit";

/**
 * Harness for integration tests against the local Supabase stack (`npm run db:start`).
 *
 * Users sign in through the real email-link flow: request a link, read it from the local test
 * inbox, and verify its one-time token as our page does. That needs no admin key, so nothing
 * here can bypass Row Level Security, and the clients behave like a signed-in browser user.
 */
export type TestUser = {
  email: string;
  userId: string;
  client: SupabaseClient<Database>;
};

const REDIRECT_TO = "http://localhost:3000/auth/callback";

/** A client of somebody who is not signed in. */
export function newClient(): SupabaseClient<Database> {
  const env = getEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** The one-time token in the link of the newest sign-in email to `email`. */
export async function readLinkToken(email: string): Promise<string> {
  const token = new URL(await waitForMagicLink(email)).searchParams.get("token_hash");
  if (!token) throw new Error("The sign-in link has no token_hash. Does the local stack use supabase/templates?");
  return token;
}

/** Signs a brand-new user in and returns a client that acts as that user. */
export async function createTestUser(label: string): Promise<TestUser> {
  const email = uniqueEmail(label);
  const client = newClient();

  const { error } = await client.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: REDIRECT_TO, shouldCreateUser: true },
  });
  if (error) throw new Error(`Could not request a sign-in link for ${label}: ${error.message}`);

  const { data, error: linkError } = await client.auth.verifyOtp({ token_hash: await readLinkToken(email), type: "email" });
  if (linkError || !data.user || !data.session) {
    throw new Error(`The sign-in link for ${label} gave no session: ${linkError?.message ?? "no user"}`);
  }

  return { email, userId: data.user.id, client };
}
