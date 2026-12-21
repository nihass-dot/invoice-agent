import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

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
