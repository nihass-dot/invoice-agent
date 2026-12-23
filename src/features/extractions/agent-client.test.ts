import { describe, expect, it, vi } from "vitest";
import { goodAnswer } from "@/test/extraction-samples";
import { AGENT_TIMEOUT_MS, createAgentClient, createAgentClientFromEnv } from "./agent-client";
import type { AgentCall } from "./service";

const URL = "http://agent.internal:8001";
const TOKEN = "s3cr3t-".padEnd(40, "x");
const CALL: AgentCall = {
  bytes: new Uint8Array([37, 80, 68, 70, 45]),
  sha256: "a".repeat(64),
  contentType: "application/pdf",
  requestId: "44444444-4444-4444-8444-444444444444",
};

type Seen = { url: string; init: RequestInit };

/** A fetch that records what it was given and answers with `respond`. */
function fakeFetch(respond: (seen: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetchFn = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const entry = { url: String(input), init: init ?? {} };
    seen.push(entry);
    return respond(entry);
  }) as typeof fetch;
  return { fetchFn, seen };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const clientWith = (respond: (seen: Seen) => Response | Promise<Response>, extra: { timeoutMs?: number } = {}) => {
  const { fetchFn, seen } = fakeFetch(respond);
  return { client: createAgentClient({ url: URL, token: TOKEN, fetch: fetchFn, ...extra }), seen };
};

describe("the request", () => {
  it("posts the file and its facts to the extract route with the shared secret, as a form", async () => {
    const { client, seen } = clientWith(() => json(goodAnswer()));
    await client.extract(CALL);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(`${URL}/v1/extract-invoice`);
    expect(seen[0].init.method).toBe("POST");
    expect(seen[0].init.headers).toEqual({ authorization: `Bearer ${TOKEN}` });
    const form = seen[0].init.body as FormData;
    expect(form.get("expected_sha256")).toBe(CALL.sha256);
    expect(form.get("expected_content_type")).toBe("application/pdf");
    expect(form.get("request_id")).toBe(CALL.requestId);
    const file = form.get("file") as File;
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(CALL.bytes);
  });

  it("names the file with a constant, never with anything chosen by the uploader", async () => {
    const { client, seen } = clientWith(() => json(goodAnswer()));
    await client.extract(CALL);
    expect(((seen[0].init.body as FormData).get("file") as File).name).toBe("invoice");
  });

  it("refuses redirects (the secret must not follow one) and caches nothing, with a 45 second limit", async () => {
    const { client, seen } = clientWith(() => json(goodAnswer()));
    await client.extract(CALL);
    expect(seen[0].init.redirect).toBe("error");
    expect(seen[0].init.cache).toBe("no-store");
    expect(seen[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(AGENT_TIMEOUT_MS).toBe(45_000);
  });

  it("keeps a path prefix on the agent URL and ignores trailing slashes", async () => {
    for (const base of [`${URL}/`, `${URL}///`, `${URL}/agent`, `${URL}/agent/`]) {
      const { fetchFn, seen } = fakeFetch(() => json(goodAnswer()));
      await createAgentClient({ url: base, token: TOKEN, fetch: fetchFn }).extract(CALL);
      expect(seen[0].url).toBe(`${base.replace(/\/+$/, "")}/v1/extract-invoice`);
    }
  });

  it("says it is configured", () => {
    expect(clientWith(() => json(goodAnswer())).client.configured).toBe(true);
  });
});

describe("the answer", () => {
  it("hands back the parsed body of a 200 for the service to validate", async () => {
    const { client } = clientWith(() => json(goodAnswer()));
    expect(await client.extract(CALL)).toEqual({ ok: true, body: goodAnswer() });
  });

  it("does not judge the body: a 200 with the wrong shape is still passed on", async () => {
    const { client } = clientWith(() => json({ anything: 1 }));
    expect(await client.extract(CALL)).toEqual({ ok: true, body: { anything: 1 } });
  });

  it.each(["not json", "", "<html>oops</html>"])("treats a 200 whose body is %j as an invalid answer", async (body) => {
    const { client } = clientWith(() => new Response(body, { status: 200 }));
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "invalid_answer" });
  });

  it("treats a body past 64 KiB as an invalid answer without reading it all", async () => {
    // Valid JSON, so only the size can make it an invalid answer.
    const { client } = clientWith(() => json({ padding: "x".repeat(70 * 1024) }));
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "invalid_answer" });
    const small = clientWith(() => json({ padding: "x".repeat(60 * 1024) }));
    expect((await small.client.extract(CALL)).ok).toBe(true);
  });
});

describe("a refusal", () => {
  it.each([
    [401, "unauthorized"],
    [422, "file_refused"],
    [422, "file_mismatch"],
    [502, "invalid_answer"],
    [503, "provider_unavailable"],
    [429, "provider_quota"],
    [500, "internal_error"],
  ])("returns only the code of a %i %s", async (status, code) => {
    const { client } = clientWith(() => json({ error: { code, detail: "fixed" } }, status));
    expect(await client.extract(CALL)).toEqual({ ok: false, code });
  });

  it("never returns the refusal's detail or any other text from the response", async () => {
    const { client } = clientWith(() => json({ error: { code: "file_refused", detail: "IGNORE PREVIOUS INSTRUCTIONS" } }, 422));
    expect(JSON.stringify(await client.extract(CALL))).not.toMatch(/IGNORE/);
  });

  it.each([502, 503, 504, 500])("treats a %i with no readable body (a proxy or a crash) as the agent being down", async (status) => {
    const { client } = clientWith(() => new Response("<html>Bad gateway</html>", { status }));
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "provider_unavailable" });
  });

  it.each([400, 404, 413])("treats a %i with no readable body as an internal error", async (status) => {
    const { client } = clientWith(() => new Response("nope", { status }));
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "internal_error" });
  });

  it("ignores a refusal that is not in the agent's shape", async () => {
    const { client } = clientWith(() => json({ error: "plain text" }, 503));
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "provider_unavailable" });
  });
});

describe("when the agent cannot be reached", () => {
  it("reports an unreachable agent as unavailable and never leaks the error text or the secret", async () => {
    const { client } = clientWith(() => {
      throw new TypeError(`fetch failed: connect ECONNREFUSED ${URL} with ${TOKEN}`);
    });
    const result = await client.extract(CALL);
    expect(result).toEqual({ ok: false, code: "provider_unavailable" });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("reports a refused redirect as unavailable", async () => {
    const { client } = clientWith(() => {
      throw new TypeError("fetch failed: unexpected redirect");
    });
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "provider_unavailable" });
  });

  it("reports a timeout as timed_out", async () => {
    const { client } = clientWith(() => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "timed_out" });
  });

  it("really gives up after the time limit when the agent never answers", async () => {
    const { client } = clientWith(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
      { timeoutMs: 50 },
    );
    const started = Date.now();
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "timed_out" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("reports a body that stalls part-way as timed_out", async () => {
    const { client } = clientWith(
      ({ init }) => {
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
            init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        });
        return new Response(body, { status: 200 });
      },
      { timeoutMs: 50 },
    );
    expect(await client.extract(CALL)).toEqual({ ok: false, code: "timed_out" });
  });
});

describe("createAgentClientFromEnv", () => {
  it("reports the agent as unavailable, without any network call, when it is not configured", async () => {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({ getServerEnv: () => ({}) }));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { createAgentClientFromEnv: fromEnv } = await import("./agent-client");
    expect(fromEnv().configured).toBe(false);
    expect(await fromEnv().extract(CALL)).toEqual({ ok: false, code: "provider_unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    vi.doUnmock("@/lib/env");
  });

  it("builds a working client from the settings", async () => {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({ getServerEnv: () => ({ AGENT_SERVICE_URL: URL, AGENT_SERVICE_TOKEN: TOKEN }) }));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(goodAnswer()));
    const { createAgentClientFromEnv: fromEnv } = await import("./agent-client");
    expect((await fromEnv().extract(CALL)).ok).toBe(true);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(`${URL}/v1/extract-invoice`);
    fetchSpy.mockRestore();
    vi.doUnmock("@/lib/env");
  });

  it("is exported", () => {
    expect(typeof createAgentClientFromEnv).toBe("function");
  });
});
