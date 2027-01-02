/**
 * Safe post-sign-in redirects (spec 001 rule 11).
 *
 * The `next` value comes from the URL, so it is attacker-controlled. We only ever redirect to a
 * path on THIS site. Anything else (absolute URLs, protocol-relative `//host`, backslashes,
 * control characters, auth-flow pages that could loop) falls back to the default page.
 */

export const DEFAULT_AFTER_SIGN_IN = "/onboarding";

const MAX_LENGTH = 2048;
const PLACEHOLDER_ORIGIN = "http://next-path.invalid";

function hasUnsafeCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    // Backslash, ASCII control characters, DEL. Browsers strip tab/CR/LF inside URLs, which
    // would turn "/\t/evil.com" into "//evil.com".
    if (char === "\\" || code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isAuthFlowPath(pathname: string): boolean {
  return (
    pathname === "/sign-in" ||
    pathname.startsWith("/sign-in/") ||
    pathname === "/auth" ||
    pathname.startsWith("/auth/")
  );
}

export function safeNextPath(
  raw: unknown,
  fallback: string = DEFAULT_AFTER_SIGN_IN,
): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) {
    return fallback;
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) return fallback;
  if (hasUnsafeCharacters(raw)) return fallback;

  let url: URL;
  try {
    url = new URL(raw, PLACEHOLDER_ORIGIN);
  } catch {
    return fallback;
  }

  // Resolve dot segments the way a browser would, then re-check the result. For example
  // "/.//evil.com" normalizes to the protocol-relative "//evil.com".
  if (url.origin !== PLACEHOLDER_ORIGIN) return fallback;
  if (url.pathname.startsWith("//")) return fallback;
  if (isAuthFlowPath(url.pathname)) return fallback;

  return url.pathname + url.search;
}

/**
 * The `next` inside the callback address that Supabase puts in the sign-in email. Only that value is used, with the same
 * checks; the address around it is ignored.
 */
export function nextPathFromCallback(rawCallbackUrl: unknown): string {
  if (typeof rawCallbackUrl !== "string" || rawCallbackUrl.length > 2 * MAX_LENGTH) return DEFAULT_AFTER_SIGN_IN;
  const url = URL.parse(rawCallbackUrl, PLACEHOLDER_ORIGIN);
  return safeNextPath(url?.searchParams.get("next"));
}
