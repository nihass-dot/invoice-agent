import { describe, expect, it } from "vitest";
import { createAuthRepo } from "./repo";

const repoAnswering = (error: { status?: number; name?: string } | null) =>
  createAuthRepo({ auth: { getUser: async () => ({ data: { user: null }, error }) } } as never);

describe("who is signed in", () => {
  it.each([
    { name: "AuthRetryableFetchError", status: 0 },
    { name: "AuthApiError", status: 500 },
  ])("fails loudly when the sign-in service cannot answer (%o)", async (error) => {
    await expect(repoAnswering(error).getUser()).rejects.toThrow("auth_unavailable");
  });

  it.each([null, { name: "AuthSessionMissingError", status: 400 }, { name: "AuthApiError", status: 401 }])(
    "is nobody without a valid session (%o)",
    async (error) => {
      expect(await repoAnswering(error).getUser()).toBeNull();
    },
  );
});
