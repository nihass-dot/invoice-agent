import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetch = vi.fn();

beforeEach(() => {
  vi.resetModules(); // the settings are read once and kept
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "key");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.test");
  vi.stubEnv("REDIS_URL", "redis://cache.test:6379");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ask = async () => {
  const { GET } = await import("./route");
  const response = GET(new NextRequest("http://app.test/healthz"));
  return { status: response.status, body: await response.json(), caching: response.headers.get("cache-control") };
};

describe("GET /healthz", () => {
  it("answers ok without calling anybody", async () => {
    expect(await ask()).toEqual({ status: 200, body: { status: "ok" }, caching: "no-store" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["NEXT_PUBLIC_SUPABASE_URL", "nonsense"],
    ["REDIS_URL", "https://user:hidden@cache.test"],
  ])("is not ok with wrong settings (%s), and does not say which", async (name, value) => {
    vi.stubEnv(name, value);
    expect(await ask()).toEqual({ status: 503, body: { status: "misconfigured" }, caching: "no-store" });
  });
});
