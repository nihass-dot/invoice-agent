import { describe, expect, it, vi } from "vitest";
import { appSettings, DemoProblem, isLocalAddress, readStack } from "./env.ts";
import { createSignIn } from "./people.ts";

const STATUS = JSON.stringify({ API_URL: "http://127.0.0.1:54321", PUBLISHABLE_KEY: "public-key", SERVICE_ROLE_KEY: "very-secret" });
const LOCAL = { url: "http://127.0.0.1:54321", publishableKey: "public-key", serviceRoleKey: "very-secret" };

describe("isLocalAddress", () => {
  it.each(["http://127.0.0.1:54321", "http://localhost:54321", "https://LOCALHOST"])("accepts %s", (address) => {
    expect(isLocalAddress(address)).toBe(true);
  });

  it.each([
    "https://abcdefgh.supabase.co",
    "http://localhost.example.com:54321",
    "http://127.0.0.1.example.com",
    "http://localhost@example.com",
    "http://localhost:secret@127.0.0.1",
    "http://example.com/?x=localhost",
    "http://example.com#127.0.0.1",
    "http://192.168.1.10:54321",
    "http://0.0.0.0:54321",
    "ftp://localhost",
    "localhost:54321",
    "",
  ])("refuses %j", (address) => {
    expect(isLocalAddress(address)).toBe(false);
  });
});

describe("readStack", () => {
  it.each(["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"])("refuses a %s elsewhere before asking anything, and does not repeat it", async (name) => {
    const ask = vi.fn(async () => STATUS);
    const local = { SUPABASE_URL: LOCAL.url, NEXT_PUBLIC_SUPABASE_URL: LOCAL.url };
    const failure = await readStack({ ...local, [name]: "https://abcdefgh.supabase.co" }, ask).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(DemoProblem);
    expect((failure as Error).message).toContain(name);
    expect((failure as Error).message).not.toContain("abcdefgh");
    expect(ask).not.toHaveBeenCalled();
  });

  it("uses the environment when everything is set there", async () => {
    const ask = vi.fn(async () => STATUS);
    const env = { NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "b" };
    expect(await readStack(env, ask)).toEqual({ url: "http://localhost:54321", publishableKey: "a", serviceRoleKey: "b" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks the local stack when something is missing", async () => {
    expect(await readStack({ SUPABASE_URL: "" }, async () => STATUS)).toEqual(LOCAL);
  });

  it("refuses an address from the stack that is not local, and an answer it does not understand", async () => {
    await expect(readStack({}, async () => STATUS.replace("127.0.0.1", "db.example.com"))).rejects.toThrow(DemoProblem);
    for (const answer of ["", "not json", "{}", STATUS.replace("very-secret", "two\\nlines")]) {
      await expect(readStack({}, async () => answer)).rejects.toThrow("did not give the address and keys");
    }
  });
});

describe("the key", () => {
  it("is never part of the app's settings file", () => {
    const text = appSettings(LOCAL);
    expect(text).toContain("NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\n");
    expect(text).toContain("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=public-key\n");
    expect(text).not.toContain("very-secret");
  });

  it("is not used for an address elsewhere, or for a person who could be real", async () => {
    expect(() => createSignIn({ ...LOCAL, url: "https://abcdefgh.supabase.co" })).toThrow(DemoProblem);
    await expect(createSignIn(LOCAL)("someone@company.test")).rejects.toThrow("example.com");
  });
});
