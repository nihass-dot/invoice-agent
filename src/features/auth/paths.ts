/**
 * Routes reachable without signing in (spec 001 rule 10). Everything else requires a session:
 * the proxy denies by default, so a new route is protected until it is listed here.
 *
 * Note: this is a first line of defense for navigation. Server components, actions and RLS
 * still verify the user themselves (constitution: authorization is checked in more than one place).
 */
const PUBLIC_PREFIXES = ["/sign-in", "/auth", "/invite"] as const;

export function isPublicPath(pathname: string): boolean {
  if (pathname === "/") return true;
  return PUBLIC_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
