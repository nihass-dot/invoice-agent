import { describe, expect, it, vi } from "vitest";
import { createBrevoMailer, type Mail } from "../src/mail.ts";
import { uuid } from "./helpers.ts";

const mail: Mail = { id: uuid(1), to: "approver@example.com", subject: "Subject", text: "Text", html: "<p>Text</p>" };
const mailerWith = (send: typeof fetch, timeoutMs?: number) => createBrevoMailer({ apiKey: "mail-key", from: "desk@example.com", fetch: send, timeoutMs });
const answering = (status: number, body: string) => mailerWith((async () => new Response(body, { status })) as typeof fetch);

describe("the mail provider", () => {
  it("gets one email with its id, the key in a header, and is not followed elsewhere", async () => {
    const send = vi.fn<typeof fetch>(async () => new Response('{"messageId":"1"}', { status: 201 }));
    expect(await mailerWith(send).send(mail)).toBe("sent");
    const [address, init] = send.mock.calls[0]!;
    expect(address).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store", headers: { "api-key": "mail-key" } });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init!.body))).toEqual({
      sender: { name: "Approval Desk", email: "desk@example.com" },
      to: [{ email: mail.to }],
      subject: "Subject",
      textContent: "Text",
      htmlContent: "<p>Text</p>",
      headers: { idempotencyKey: mail.id },
    });
  });

  it.each([
    [201, "{}", "sent"],
    [202, "", "sent"],
    [400, '{"code":"duplicate_parameter"}', "sent"],
    [400, '{"code":"duplicate_request"}', "sent"],
    [400, '{"code":"invalid_parameter"}', "not_sent"],
    [401, '{"code":"unauthorized"}', "not_sent"],
    [402, "", "not_sent"],
    [429, "", "not_sent"],
    [400, "<html>", "unknown"],
    [400, "{}", "unknown"],
    [408, "", "unknown"],
    [500, "", "unknown"],
    [503, "", "unknown"],
  ])("answers %i %s: %s", async (status, body, result) => {
    expect(await answering(status, body).send(mail)).toBe(result);
  });

  it("cannot tell when it is away or too slow", async () => {
    expect(await mailerWith(() => Promise.reject(new TypeError("fetch failed"))).send(mail)).toBe("unknown");
    const silent = ((_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    expect(await mailerWith(silent, 20).send(mail)).toBe("unknown");
  });
});
