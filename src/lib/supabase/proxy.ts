import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/lib/db/database.types";
import { getEnv } from "@/lib/env";
import { sessionCookieOptions } from "./cookie-options";

/**
 * Refreshes the session cookies for this request and reports whether the caller is signed in.
 *
 * Uses `getClaims()`, which verifies the access token's signature, rather than trusting the
 * cookie contents. The returned `response` carries any refreshed cookies and must be returned
 * (or have its cookies copied onto another response) so the browser keeps a valid session.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  const env = getEnv();

  const supabase = createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: sessionCookieOptions(env.NEXT_PUBLIC_APP_URL),
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet, headers) => {
          // Make refreshed cookies visible to the rest of this request...
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          // ...and send them to the browser, with the cache headers the library requires.
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
          for (const [key, value] of Object.entries(headers)) {
            response.headers.set(key, value);
          }
        },
      },
    },
  );

  const { data, error } = await supabase.auth.getClaims();
  // The sign-in service cannot be reached: let the page answer with its error screen instead of
  // redirecting to sign-in. Every page still checks the user itself, and RLS guards the data.
  const unreachable = error?.name === "AuthRetryableFetchError" || (error?.status ?? 0) >= 500;

  return { response, isAuthenticated: Boolean(data?.claims) || unreachable };
}

/** Copies cookies and headers set during session refresh onto a redirect response. */
export function copyAuthState(from: NextResponse, to: NextResponse): NextResponse {
  for (const cookie of from.cookies.getAll()) {
    to.cookies.set(cookie);
  }
  for (const key of ["cache-control", "expires", "pragma"]) {
    const value = from.headers.get(key);
    if (value) to.headers.set(key, value);
  }
  return to;
}
