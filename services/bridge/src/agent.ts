import { agentErrorSchema } from "./answer.ts";

export type AgentCall = {
  bytes: Uint8Array;
  sha256: string;
  contentType: string;
  /** Echoed by the agent, and useful to find one reading in its logs: the reading's id. */
  requestId: string;
};

/** The agent refuses for now because of its own limit a minute. It did not look at the file, so nothing was paid. */
export const AGENT_FULL = "agent_full";

/** The agent's answer, not yet trusted: `body` is parsed JSON of unknown shape. */
export type AgentResult = { ok: true; body: unknown } | { ok: false; code: string };

export interface AgentClient {
  extract(call: AgentCall): Promise<AgentResult>;
}

/** Spec 003 rule 12: the whole call is one bounded request. */
export const AGENT_TIMEOUT_MS = 45_000;
/** A real answer is well under 2 KB; anything near this is not one. */
const MAX_RESPONSE_BYTES = 64 * 1024;

type Config = { url: string; token: string; timeoutMs?: number; fetch?: typeof fetch };

/** Reads at most `limit` bytes of a response body, or returns null when there is more. */
async function readCapped(response: Response, limit: number): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * The only code in the bridge that calls the agent service, or is given its URL and shared secret. Nothing from a
 * response, and nothing about the request, is logged or returned beyond a short fixed code: a response may quote text
 * from an invoice, and the request carries the secret. Redirects are refused so the secret cannot be sent elsewhere.
 * Never throws.
 */
export function createAgentClient(config: Config): AgentClient {
  const send = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? AGENT_TIMEOUT_MS;
  // Appended, not resolved: a path prefix on the agent URL (https://host/agent) must survive.
  const endpoint = new URL(`${config.url.replace(/\/+$/, "")}/v1/extract-invoice`);

  return {
    async extract(call: AgentCall): Promise<AgentResult> {
      const form = new FormData();
      // The file name is a constant: the agent never needs the uploader's name, and it is attacker-chosen text.
      form.set("file", new Blob([new Uint8Array(call.bytes)], { type: call.contentType }), "invoice");
      form.set("expected_sha256", call.sha256);
      form.set("expected_content_type", call.contentType);
      form.set("request_id", call.requestId);

      let response: Response;
      try {
        response = await send(endpoint, {
          method: "POST",
          body: form,
          headers: { authorization: `Bearer ${config.token}` },
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        return { ok: false, code: name === "TimeoutError" || name === "AbortError" ? "timed_out" : "provider_unavailable" };
      }

      let text: string | null;
      try {
        text = await readCapped(response, MAX_RESPONSE_BYTES);
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        return { ok: false, code: name === "TimeoutError" || name === "AbortError" ? "timed_out" : "provider_unavailable" };
      }
      if (text === null) return { ok: false, code: "invalid_answer" };

      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }

      if (response.status === 200) {
        return body === undefined ? { ok: false, code: "invalid_answer" } : { ok: true, body };
      }
      const refusal = agentErrorSchema.safeParse(body);
      if (refusal.success) {
        const { code, detail } = refusal.data.error;
        return { ok: false, code: code === "provider_quota" && detail === "rate_limit" ? AGENT_FULL : code };
      }
      // No readable refusal: a proxy or a crashed server answered. An outage looks like this; a rejected request does not.
      return { ok: false, code: response.status >= 500 ? "provider_unavailable" : "internal_error" };
    },
  };
}
