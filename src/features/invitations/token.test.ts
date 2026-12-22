import { describe, expect, it } from "vitest";
import { generateInvitationToken, hashInvitationToken } from "./token";

describe("generateInvitationToken", () => {
  it("is 32 random bytes as URL-safe base64 (43 characters)", () => {
    expect(generateInvitationToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("never repeats", () => {
    const tokens = new Set(Array.from({ length: 2000 }, generateInvitationToken));
    expect(tokens.size).toBe(2000);
  });
});

describe("hashInvitationToken", () => {
  // Published SHA-256 test vectors. The database side is pinned to the same vector in
  // supabase/tests/database/06-accept-invitation.test.sql, and the integration test proves a hash
  // made here is accepted by `accept_invitation`.
  it("matches the SHA-256 test vectors, as lowercase hex of the UTF-8 bytes", () => {
    expect(hashInvitationToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(hashInvitationToken("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("produces the 64 lowercase hex characters the database requires", () => {
    expect(hashInvitationToken(generateInvitationToken())).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is not the token and changes with any change to it", () => {
    const token = generateInvitationToken();
    expect(hashInvitationToken(token)).not.toContain(token);
    expect(hashInvitationToken(token)).not.toBe(hashInvitationToken(token + "a"));
  });
});
