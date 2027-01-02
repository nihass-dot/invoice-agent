import { NextResponse, type NextRequest } from "next/server";
import { isPublicPath } from "@/features/auth/paths";
import { copyAuthState, updateSession } from "@/lib/supabase/proxy";

/**
 * Runs before every matched request. It refreshes the session and redirects people who are not
 * signed in away from private pages (spec 001 rule 10). It is deny-by-default: only paths listed
 * in `isPublicPath` are open. Pages and actions still verify the user themselves.
 *
 * It deliberately does NOT bounce signed-in users away from /sign-in: `getClaims()` only checks
 * the token locally, so a session revoked on the server still looks signed in here, and a page
 * that sends that user to /sign-in would loop forever. The sign-in page asks the auth server.
 */
export async function proxy(request: NextRequest) {
  const { response, isAuthenticated } = await updateSession(request);
  const { pathname, search } = request.nextUrl;

  if (!isAuthenticated && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    url.search = "";
    url.searchParams.set("next", `${pathname}${search}`);
    return copyAuthState(response, NextResponse.redirect(url));
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except Next.js internals, static image files and the health check, which must not ask Supabase anything.
    "/((?!healthz$|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
