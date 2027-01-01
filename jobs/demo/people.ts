// The only place that uses the service-role key for the demo, and only for accounts: it creates an invented person and
// signs them in without sending an email. What it hands back is an ordinary signed-in client, so row level security and
// every limit apply to all that follows.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../src/lib/db/database.types.ts";
import { DemoProblem, requireLocal, type Stack } from "./env.ts";

export type DemoPerson = { userId: string; created: boolean; client: SupabaseClient<Database> };
export type SignIn = (email: string) => Promise<DemoPerson>;

const why = (error: { code?: string } | null) => error?.code ?? "no answer: is the local stack running?";
const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

export function createSignIn(stack: Stack): SignIn {
  requireLocal(stack.url, "The Supabase address");
  const accounts = createClient(stack.url, stack.serviceRoleKey, { auth }).auth.admin;

  return async (email) => {
    // example.com belongs to nobody, so no real person's account can be created or opened here.
    if (!email.endsWith("@example.com")) throw new DemoProblem("Demo people must have an example.com address.");

    const { error } = await accounts.createUser({ email, email_confirm: true });
    if (error && error.code !== "email_exists") throw new DemoProblem(`Could not create ${email} (${why(error)}).`);

    const link = await accounts.generateLink({ type: "magiclink", email });
    if (link.error) throw new DemoProblem(`Could not sign ${email} in (${why(link.error)}).`);

    const client = createClient<Database>(stack.url, stack.publishableKey, { auth });
    const session = await client.auth.verifyOtp({ type: "magiclink", token_hash: link.data.properties.hashed_token });
    if (session.error || !session.data.user) throw new DemoProblem(`Could not sign ${email} in (${why(session.error)}).`);
    return { userId: session.data.user.id, created: !error, client };
  };
}
