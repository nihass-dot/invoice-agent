import { beforeEach, describe, expect, it } from "vitest";
import { createTestUser, newClient, readLinkToken } from "@/test/integration";
import { uniqueEmail } from "@/test/mailpit";

// Spec 001 rule 1. Supabase's API accepts passwords whatever this app does, so this asks the real sign-in service.
const password = "a-long-enough-password-1";

async function expectPasswordRefused(email: string) {
  const { data, error } = await newClient().auth.signInWithPassword({ email, password });
  expect(data.session).toBeNull();
  // 403 comes from our hook: a wrong password would be 400, so this also proves that the password itself was right.
  expect(error).toMatchObject({ status: 403, message: expect.stringContaining("Passwords are not used") });
}

describe("somebody registers another person's address with a password", () => {
  let email: string;

  beforeEach(async () => {
    email = uniqueEmail("registered-by-stranger");
    const { data, error } = await newClient().auth.signUp({ email, password });
    expect(error).toBeNull();
    expect(data.session).toBeNull();
  });

  it("cannot use the password once the owner of the address has confirmed it", async () => {
    const owner = newClient();
    const confirmed = await owner.auth.verifyOtp({ token_hash: await readLinkToken(email), type: "email" });
    expect(confirmed.error).toBeNull();
    expect(confirmed.data.session).not.toBeNull();

    await expectPasswordRefused(email);
    expect((await owner.auth.refreshSession()).error).toBeNull(); // the owner is not affected
  });

  it("cannot use the password before that either", async () => {
    const { data, error } = await newClient().auth.signInWithPassword({ email, password });
    expect(data.session).toBeNull();
    expect(error).not.toBeNull();
  });
});

describe("a signed-in person sets a password through the API", () => {
  it("cannot sign in with it", async () => {
    const user = await createTestUser("sets-password");
    expect((await user.client.auth.updateUser({ password })).error).toBeNull();
    await expectPasswordRefused(user.email);
  });
});
