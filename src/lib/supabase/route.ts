import { createServerClient } from "@supabase/ssr";
import type { NextRequest, NextResponse } from "next/server";
import type { Database } from "@/lib/db/database.types";
import { getEnv } from "@/lib/env";
import { sessionCookieOptions } from "./cookie-options";

/**
 * Supabase client for a Route Handler that returns its own response (for example a redirect).
 * Session cookies and the required no-cache headers are written onto THAT response, so a CDN
 * can never cache one user's session for another.
 */
export function createSupabaseRouteClient(
  request: NextRequest,
  response: NextResponse,
) {
  const env = getEnv();

  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: sessionCookieOptions(env.NEXT_PUBLIC_APP_URL),
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet, headers) => {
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
}
