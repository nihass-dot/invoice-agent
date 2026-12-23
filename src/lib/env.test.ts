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
  const token = "t".repeat(40);

  it("allows both to be missing, or blank", () => {
    expect(parseServerEnv({})).toEqual({});
    expect(parseServerEnv({ AGENT_SERVICE_URL: "", AGENT_SERVICE_TOKEN: "" })).toEqual({});
  });

  it("accepts a URL and a long enough token", () => {
    expect(parseServerEnv({ AGENT_SERVICE_URL: "http://127.0.0.1:8001", AGENT_SERVICE_TOKEN: token })).toEqual({
      AGENT_SERVICE_URL: "http://127.0.0.1:8001",
      AGENT_SERVICE_TOKEN: token,
    });
  });

  it.each(["http://user:pw@agent:8001", "https://user@agent"])("rejects the URL %s, which carries credentials", (url) => {
    expect(() => parseServerEnv({ AGENT_SERVICE_URL: url })).toThrowError(/AGENT_SERVICE_URL/);
  });

  it.each(["ftp://agent", "not a url", "javascript:alert(1)"])("rejects the URL %s", (url) => {
    expect(() => parseServerEnv({ AGENT_SERVICE_URL: url })).toThrowError(/AGENT_SERVICE_URL/);
  });

  it.each(["short", "a".repeat(31), `${"a".repeat(20)} ${"a".repeat(20)}`, "é".repeat(40)])(
    "rejects the token %j, which the agent would refuse",
    (bad) => {
      expect(() => parseServerEnv({ AGENT_SERVICE_TOKEN: bad })).toThrowError(/AGENT_SERVICE_TOKEN/);
    },
  );

  it("never puts the token in an error message", () => {
    const secret = "secret value with spaces that is long enough to pass the length check";
    expect(() => parseServerEnv({ AGENT_SERVICE_TOKEN: secret })).not.toThrowError(/secret value/);
  });
});
