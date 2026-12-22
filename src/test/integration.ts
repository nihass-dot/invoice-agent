import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import { getEnv } from "@/lib/env";
import { uniqueEmail, waitForMagicLink } from "./mailpit";

/**
 * Harness for integration tests against the local Supabase stack (`npm run db:start`).
 *
 * Users sign in through the real email-link flow: request a link, read it from the local test
 * inbox, follow it, and take the session from the redirect. That needs no admin key, so nothing
 * here can bypass Row Level Security, and the clients behave like a signed-in browser user.
 */
export type TestUser = {
  email: string;
  userId: string;
  client: SupabaseClient<Database>;
};

const REDIRECT_TO = "http://localhost:3000/auth/callback";

function newClient(): SupabaseClient<Database> {
  const env = getEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    // Implicit flow returns the tokens in the redirect, which this harness reads directly.
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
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

  const link = await waitForMagicLink(email);
  // Do not follow the redirect: the tokens are in the Location header's fragment.
  const response = await fetch(link, { redirect: "manual" });
  const location = response.headers.get("location");
  if (!location) throw new Error(`Sign-in link for ${label} did not redirect (status ${response.status})`);

  const fragment = new URL(location).hash.replace(/^#/, "");
  const params = new URLSearchParams(fragment);
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (!accessToken || !refreshToken) {
    throw new Error(`Sign-in link for ${label} returned no session: ${params.get("error_description") ?? "unknown error"}`);
  }

  const { data, error: sessionError } = await client.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken,
  });
  if (sessionError || !data.user) {
    throw new Error(`Could not start a session for ${label}: ${sessionError?.message ?? "no user"}`);
  }

  return { email, userId: data.user.id, client };
}
