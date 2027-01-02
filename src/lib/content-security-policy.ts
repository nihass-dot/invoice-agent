/**
 * What a page of this app may load (spec 001, "Browser protection"). Everything comes from this site.
 *
 * `'unsafe-inline'` for scripts is the known gap: the pages are prerendered (Cache Components), so the inline scripts
 * Next.js writes into them cannot carry a per-request nonce. Styles need it for the inline styles that motion sets.
 * The invoice download is a normal navigation to the file host, which a policy on this page does not limit.
 */
export function contentSecurityPolicy({ development }: { development: boolean }): string {
  return [
    "default-src 'self'",
    // React's development build uses eval for its error screens. Production never does.
    `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:", // `data:` is the grain on the landing page's card
    "font-src 'self'",
    // The browser talks to this site only; the server talks to Supabase. Development adds the reload socket.
    `connect-src 'self'${development ? " ws:" : ""}`,
    "worker-src 'none'",
    "frame-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "form-action 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
