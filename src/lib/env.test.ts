import { describe, expect, it } from "vitest";
import { parseEnv, parseServerEnv } from "./env";

const valid = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
};

describe("parseEnv", () => {
  it("accepts a complete, valid environment", () => {
    expect(parseEnv(valid)).toEqual(valid);
  });

  it("lists every missing variable in one error", () => {
    expect(() => parseEnv({})).toThrowError(/NEXT_PUBLIC_SUPABASE_URL/);
    expect(() => parseEnv({})).toThrowError(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
    expect(() => parseEnv({})).toThrowError(/NEXT_PUBLIC_APP_URL/);
  });

  it("rejects a malformed URL", () => {
    expect(() =>
      parseEnv({ ...valid, NEXT_PUBLIC_APP_URL: "not-a-url" }),
    ).toThrowError(/NEXT_PUBLIC_APP_URL/);
  });
});

describe("parseServerEnv", () => {
  it("allows the Redis address to be missing, or blank", () => {
    expect(parseServerEnv({})).toEqual({});
    expect(parseServerEnv({ REDIS_URL: "" })).toEqual({});
  });

  it("accepts a Redis address, with or without TLS", () => {
    for (const REDIS_URL of ["redis://127.0.0.1:6379", "rediss://cache.example.com:6379"]) {
      expect(parseServerEnv({ REDIS_URL })).toEqual({ REDIS_URL });
    }
  });

  it("rejects another kind of address, and never shows it", () => {
    expect(() => parseServerEnv({ REDIS_URL: "https://user:hidden@cache" })).toThrowError(/REDIS_URL/);
    expect(() => parseServerEnv({ REDIS_URL: "https://user:hidden@cache" })).not.toThrowError(/hidden/);
  });

  it("no longer knows the agent service (only the bridge does)", () => {
    expect(parseServerEnv({ AGENT_SERVICE_URL: "http://127.0.0.1:8001", AGENT_SERVICE_TOKEN: "t".repeat(40) })).toEqual({});
  });
});
