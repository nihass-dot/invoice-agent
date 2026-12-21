import { NextResponse, type NextRequest } from "next/server";
import { createAuthRepo } from "@/features/auth/repo";
import { safeNextPath } from "@/features/auth/next-path";
import { completeSignIn } from "@/features/auth/service";
import { getEnv } from "@/lib/env";
import { createSupabaseRouteClient } from "@/lib/supabase/route";

/**
 * Landing point of the magic link. Exchanges the one-time `code` for a session cookie, then sends
 * the user to `next` (validated) or the default page. A bad, expired, or other-device link goes
 * back to the sign-in page with a friendly message instead of an error page.
 */
export async function GET(request: NextRequest) {
  // Read the request BEFORE touching env. With Cache Components a handler that has not read
  // request data yet is prerendered at build time, where env vars (and this call) do not exist.
  const params = request.nextUrl.searchParams;
  const origin = new URL(getEnv().NEXT_PUBLIC_APP_URL).origin;
  const next = safeNextPath(params.get("next"));

  const failure = () => {
    const url = new URL("/sign-in", origin);
    url.searchParams.set("error", "link_invalid");
    url.searchParams.set("next", next);
    return NextResponse.redirect(url);
  };

  // Supabase reports problems (for example an expired link) as ?error=... on this URL.
  if (params.get("error")) return failure();

  const success = NextResponse.redirect(new URL(next, origin));
  const supabase = createSupabaseRouteClient(request, success);

  const result = await completeSignIn(
    { code: params.get("code") },
    { repo: createAuthRepo(supabase) },
  );

  return result.ok ? success : failure();
}
