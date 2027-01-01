/**
 * The session cookies are used by the server only (there is no browser Supabase client), so scripts may not
 * read them. `secure` follows the app's own address, so that local http keeps working.
 */
export const sessionCookieOptions = (appUrl: string) => ({
  httpOnly: true,
  secure: appUrl.startsWith("https://"),
});
