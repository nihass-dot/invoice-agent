import { createServerClient } from "@supabase/ssr";
import { io } from "next/cache";
import { cookies } from "next/headers";
import type { Database } from "@/lib/db/database.types";
import { getEnv } from "@/lib/env";
import { sessionCookieOptions } from "./cookie-options";

/**
 * Supabase client for Server Components, Server Actions and Route Handlers that read the
 * signed-in user's session from cookies. Create one per request; never share it between requests.
 *
 * Always identify the user with `supabase.auth.getUser()` on the server. Never trust
 * `getSession()` here: the session lives in a cookie the browser controls.
 */
export async function createSupabaseServerClient() {
  const cookieStore = await cookies();
  // The Supabase client reads the current time while validating sessions. With Cache Components,
  // that must happen at request time, never during prerendering (see Next.js `io()` docs).
  await io();
  const env = getEnv();

  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: sessionCookieOptions(env.NEXT_PUBLIC_APP_URL),
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (cookiesToSet) => {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Called from a Server Component, which cannot set cookies. This is fine:
            // the proxy refreshes the session on every request.
          }
        },
      },
    },
  );
}
