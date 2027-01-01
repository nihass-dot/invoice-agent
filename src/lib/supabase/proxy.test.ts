import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { updateSession } from "./proxy";

const claims = vi.hoisted(() => vi.fn());
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: claims } }) }));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "key",
    NEXT_PUBLIC_APP_URL: "http://app.test",
  }),
}));

const signedIn = async (answer: object) => {
  claims.mockResolvedValue(answer);
  return (await updateSession(new NextRequest("http://app.test/acme"))).isAuthenticated;
};

describe("the proxy's session check", () => {
  it("does not send people to sign in when the sign-in service cannot answer", async () => {
    expect(await signedIn({ data: null, error: { name: "AuthRetryableFetchError", status: 0 } })).toBe(true);
    expect(await signedIn({ data: null, error: { name: "AuthApiError", status: 503 } })).toBe(true);
  });

  it("treats a missing or refused session as signed out", async () => {
    expect(await signedIn({ data: null, error: null })).toBe(false);
    expect(await signedIn({ data: null, error: { name: "AuthApiError", status: 401 } })).toBe(false);
  });
});
