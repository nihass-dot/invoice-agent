/**
 * Reads sign-in emails from the local Supabase test inbox (Mailpit). Test code only, local
 * development only: hosted projects have no such inbox. Shared by the Playwright e2e tests and the
 * Vitest integration tests. The emails are the templates in `supabase/templates/`.
 */
const MAILPIT_URL = "http://127.0.0.1:54324";

type MailpitSearchResult = { messages?: { ID: string }[] };
type MailpitMessage = { HTML?: string };
type WaitOptions = { timeoutMs?: number; minMessages?: number };

function decodeHtmlEntities(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&#x3D;/g, "=").replace(/&#39;/g, "'").replace(/&#43;/g, "+");
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null; // The inbox may still be starting; the caller keeps polling until its deadline.
  }
}

/**
 * Waits for a sign-in email to `email` and returns what `pattern` captures in the newest one.
 * Pass `minMessages` when the address already received earlier emails, so the call waits for
 * the new one instead of returning a stale value.
 */
async function waitForInEmail(
  email: string,
  pattern: RegExp,
  { timeoutMs = 20_000, minMessages = 1 }: WaitOptions = {},
): Promise<string> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const search = await getJson<MailpitSearchResult>(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
    );
    const messages = search?.messages;

    if (messages && messages.length >= minMessages) {
      const message = await getJson<MailpitMessage>(`${MAILPIT_URL}/api/v1/message/${messages[0].ID}`);
      const match = message?.HTML?.match(pattern);
      if (match) return decodeHtmlEntities(match[1]);
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`No sign-in email for ${email} with ${pattern} within ${timeoutMs}ms`);
}

/** The link in the newest sign-in email. It opens our own page, which signs in when its button is pressed. */
export function waitForMagicLink(email: string, options?: WaitOptions): Promise<string> {
  return waitForInEmail(email, /href="(https?:\/\/[^"]+\/auth\/confirm\?[^"]+)"/, options);
}

/** The code in the newest sign-in email. */
export function waitForSignInCode(email: string, options?: WaitOptions): Promise<string> {
  return waitForInEmail(email, />\s*(\d{6})\s*</, options);
}

export function uniqueEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}
