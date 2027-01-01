import { describe, expect, it, vi } from "vitest";
import { checkSite, PRIVATE_PORTS } from "./site";

const SHA = "a".repeat(40);
const LIVE = new URL("https://desk.example");

/** A site that is as it should be, except for what the test changes. */
function site(changes: Record<string, () => Response> = {}) {
  const pages: Record<string, () => Response> = {
    "https://desk.example/": () => new Response(`<html data-dpl-id="${SHA}">`),
    "https://desk.example/sign-in": () => new Response("sign in"),
    "https://desk.example/healthz": () => Response.json({ status: "ok" }),
    "http://desk.example/": () => new Response(null, { status: 308, headers: { location: "https://desk.example/" } }),
    ...changes,
  };
  return { fetch: vi.fn(async (url: URL) => pages[url.href]!()) as unknown as typeof fetch, answers: async () => false };
}
const failed = async (...args: Parameters<typeof checkSite>) => (await checkSite(...args)).filter((check) => !check.ok).map((check) => check.name);

describe("the smoke test", () => {
  it("passes for the released version with nothing else open", async () => {
    expect(await failed(LIVE, SHA, site())).toEqual([]);
  });

  it("fails for another version", async () => {
    const other = "b".repeat(40);
    expect(await failed(LIVE, other, site())).toEqual([`it is version ${other}`]);
  });

  it("fails when a private port answers", async () => {
    for (const open of PRIVATE_PORTS) {
      expect(await failed(LIVE, SHA, { ...site(), answers: async (_, port) => port === open })).toEqual([`port ${open} is closed`]);
    }
  });

  it("fails when plain HTTP is served, when the health check is not fine, and when nothing answers", async () => {
    expect(await failed(LIVE, SHA, site({ "http://desk.example/": () => new Response("hello") }))).toEqual(["plain HTTP leads to HTTPS"]);
    expect(await failed(LIVE, SHA, site({ "https://desk.example/healthz": () => Response.json({ status: "misconfigured" }, { status: 503 }) }))).toEqual(["the health check is fine"]);
    const silent = { fetch: () => Promise.reject(new Error("offline")), answers: async () => false };
    expect((await failed(LIVE, SHA, silent)).length).toBe(5);
  });

  it("asks a laptop for neither HTTPS nor closed ports", async () => {
    const local = { fetch: async () => new Response("x"), answers: () => Promise.reject(new Error("not asked")) };
    expect(await checkSite(new URL("http://localhost:3000"), SHA, local)).toHaveLength(4);
  });
});
