/**
 * Reads sign-in emails from the local Supabase test inbox (Mailpit). Local development only:
 * hosted projects do not have this inbox.
 */
const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

type MailpitSearchResult = { messages?: { ID: string }[] };
type MailpitMessage = { HTML?: string; Text?: string };

function decodeHtmlEntities(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&#x3D;/g, "=").replace(/&#39;/g, "'");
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
    const search = await fetch(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
    );
    const { messages } = (await search.json()) as MailpitSearchResult;

    if (messages && messages.length >= minMessages) {
      const detail = await fetch(`${MAILPIT_URL}/api/v1/message/${messages[0].ID}`);
      const message = (await detail.json()) as MailpitMessage;
      const body = `${message.HTML ?? ""}\n${message.Text ?? ""}`;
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
