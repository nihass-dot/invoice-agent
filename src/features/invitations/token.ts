import { createHash, randomBytes } from "node:crypto";

/** 32 random bytes, URL-safe base64 (43 characters). This is the secret in the invitation link. */
export function generateInvitationToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * sha256 of the token's UTF-8 bytes, as lowercase hex. This is the only form the database stores,
 * and it must equal the hash `accept_invitation` computes in SQL from the raw token.
 */
export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
