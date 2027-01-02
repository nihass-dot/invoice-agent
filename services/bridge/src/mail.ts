// Sends one email. The only file that knows the provider (spec 004 rule 25), so another one means another function here.
const ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const TIMEOUT_MS = 10_000;

/** `id` is a UUID. Two sends with the same id within 30 minutes arrive as one email. */
export type Mail = { id: string; to: string; subject: string; text: string; html: string };
/** `unknown`: it may have been accepted, so it may only be tried again with the same id. */
export type MailResult = "sent" | "not_sent" | "unknown";

export interface Mailer {
  /** Never throws. */
  send(mail: Mail): Promise<MailResult>;
}

/** Whether the provider refuses because it already took an email with this id. Null when its answer cannot be read. */
async function isRepeat(response: Response): Promise<boolean | null> {
  try {
    const { code } = (await response.json()) as { code?: unknown };
    return typeof code === "string" ? code.startsWith("duplicate_") : null;
  } catch {
    return null;
  }
}

async function readResult(response: Response): Promise<MailResult> {
  if (response.ok) return "sent";
  if (response.status === 400) {
    const repeat = await isRepeat(response);
    if (repeat === null) return "unknown";
    return repeat ? "sent" : "not_sent";
  }
  // A wrong key, a used-up quota, a refused sender: nothing was sent. A timeout or trouble on their side says nothing.
  return response.status > 400 && response.status < 500 && response.status !== 408 ? "not_sent" : "unknown";
}

/** https://developers.brevo.com/reference/sendtransacemail. What it answers is never kept: it may repeat an address. */
export function createBrevoMailer(config: { apiKey: string; from: string; fetch?: typeof fetch; timeoutMs?: number }): Mailer {
  const send = config.fetch ?? fetch;
  return {
    async send(mail) {
      try {
        const response = await send(ENDPOINT, {
          method: "POST",
          headers: { "api-key": config.apiKey, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            sender: { name: "Approval Desk", email: config.from },
            to: [{ email: mail.to }],
            subject: mail.subject,
            textContent: mail.text,
            htmlContent: mail.html,
            headers: { idempotencyKey: mail.id },
          }),
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(config.timeoutMs ?? TIMEOUT_MS),
        });
        return await readResult(response);
      } catch {
        return "unknown";
      }
    },
  };
}
