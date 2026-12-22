/**
 * Reads sign-in emails from the local Supabase test inbox (Mailpit). Test code only, local
 * development only: hosted projects have no such inbox. Shared by the Playwright e2e tests and the
 * Vitest integration tests.
 */
const MAILPIT_URL = "http://127.0.0.1:54324";

type MailpitSearchResult = { messages?: { ID: string }[] };
type MailpitMessage = { HTML?: string; Text?: string };

function decodeHtmlEntities(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&#x3D;/g, "=").replace(/&#39;/g, "'");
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
 * Waits for the magic-link email sent to `email` and returns its sign-in URL (the newest one).
 * Pass `minMessages` when the address already received earlier emails, so the call waits for
 * the new one instead of returning a stale link.
 */
export async function waitForMagicLink(
  email: string,
  { timeoutMs = 20_000, minMessages = 1 }: { timeoutMs?: number; minMessages?: number } = {},
): Promise<string> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const search = await getJson<MailpitSearchResult>(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
    );
    const messages = search?.messages;

    if (messages && messages.length >= minMessages) {
      const message = await getJson<MailpitMessage>(`${MAILPIT_URL}/api/v1/message/${messages[0].ID}`);
      const body = `${message?.HTML ?? ""}\n${message?.Text ?? ""}`;
      const match = body.match(/https?:\/\/[^\s"'<>]+\/auth\/v1\/verify[^\s"'<>]*/);
      if (match) return decodeHtmlEntities(match[0]);
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`No magic-link email for ${email} within ${timeoutMs}ms`);
}

export function uniqueEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}
