import { describe, expect, it, vi } from "vitest";
import {
  completeSignIn,
  requestMagicLink,
  signOut,
  type AuthRepo,
  type AuthRepoError,
} from "./service";

function fakeRepo(overrides: Partial<AuthRepo> = {}): AuthRepo {
  return {
    getUser: vi.fn(async () => null),
    sendMagicLink: vi.fn(async () => null as AuthRepoError),
    exchangeCodeForSession: vi.fn(async () => null as AuthRepoError),
    signOut: vi.fn(async () => null as AuthRepoError),
    ...overrides,
  };
}

const appUrl = "http://localhost:3000";

describe("requestMagicLink", () => {
  it("sends the link to the normalized email and returns it", async () => {
    const repo = fakeRepo();
    const result = await requestMagicLink(
      { email: "  Bob@Example.com ", next: "/acme/invoices" },
      { repo, appUrl },
    );
    expect(result).toEqual({ ok: true, email: "bob@example.com" });
    expect(repo.sendMagicLink).toHaveBeenCalledWith(
      "bob@example.com",
      "http://localhost:3000/auth/callback?next=%2Facme%2Finvoices",
    );
  });

  it("puts the default page in the link when next is missing or hostile", async () => {
    for (const next of [undefined, "https://evil.example", "//evil.example"]) {
      const repo = fakeRepo();
      await requestMagicLink({ email: "a@example.com", next }, { repo, appUrl });
      expect(repo.sendMagicLink).toHaveBeenCalledWith(
        "a@example.com",
        "http://localhost:3000/auth/callback?next=%2Fonboarding",
      );
    }
  });

  it("ignores a trailing slash or path in the configured app URL", async () => {
    const repo = fakeRepo();
    await requestMagicLink(
      { email: "a@example.com", next: "/x" },
      { repo, appUrl: "http://localhost:3000/some/path/" },
    );
    expect(repo.sendMagicLink).toHaveBeenCalledWith(
      "a@example.com",
      "http://localhost:3000/auth/callback?next=%2Fx",
    );
  });

  it("rejects an invalid email without calling the repo", async () => {
    const repo = fakeRepo();
    const result = await requestMagicLink(
      { email: "nope", next: undefined },
      { repo, appUrl },
    );
    expect(result).toEqual({ ok: false, reason: "invalid_email" });
    expect(repo.sendMagicLink).not.toHaveBeenCalled();
  });

  it("maps rate limiting to a friendly reason", async () => {
    for (const error of [
      { status: 429 },
      { code: "over_email_send_rate_limit" },
      { code: "over_request_rate_limit" },
    ]) {
      const repo = fakeRepo({ sendMagicLink: vi.fn(async () => error) });
      const result = await requestMagicLink(
        { email: "a@example.com", next: undefined },
        { repo, appUrl },
      );
      expect(result).toEqual({ ok: false, reason: "rate_limited" });
    }
  });

  it("hides other provider errors behind a generic reason", async () => {
    const repo = fakeRepo({
      sendMagicLink: vi.fn(async () => ({ status: 500, code: "unexpected_failure" })),
    });
    const result = await requestMagicLink(
      { email: "a@example.com", next: undefined },
      { repo, appUrl },
    );
    expect(result).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("completeSignIn", () => {
  it("succeeds when the code exchange succeeds", async () => {
    const repo = fakeRepo();
    expect(await completeSignIn({ code: "abc" }, { repo })).toEqual({ ok: true });
    expect(repo.exchangeCodeForSession).toHaveBeenCalledWith("abc");
  });

  it("fails when the code exchange fails", async () => {
    const repo = fakeRepo({
      exchangeCodeForSession: vi.fn(async () => ({ status: 400, code: "bad_code" })),
    });
    expect(await completeSignIn({ code: "abc" }, { repo })).toEqual({ ok: false });
  });

  it("fails without calling the repo when the code is missing or malformed", async () => {
    for (const code of [null, undefined, "", 123, "x".repeat(600)]) {
      const repo = fakeRepo();
      expect(await completeSignIn({ code }, { repo })).toEqual({ ok: false });
      expect(repo.exchangeCodeForSession).not.toHaveBeenCalled();
    }
  });
});

describe("signOut", () => {
  it("revokes every session of the user (global scope) when the auth server answers", async () => {
    const repo = fakeRepo();
    expect(await signOut({ repo })).toEqual({ ok: true, revokedEverywhere: true });
    expect(repo.signOut).toHaveBeenCalledOnce();
    expect(repo.signOut).toHaveBeenCalledWith("global");
  });

  it("falls back to clearing this browser's session when the auth server fails", async () => {
    const repo = fakeRepo({
      signOut: vi.fn(async (scope: "global" | "local") =>
        scope === "global" ? ({ status: 503 } as AuthRepoError) : null,
      ),
    });
    expect(await signOut({ repo })).toEqual({ ok: true, revokedEverywhere: false });
    expect(repo.signOut).toHaveBeenNthCalledWith(1, "global");
    expect(repo.signOut).toHaveBeenNthCalledWith(2, "local");
  });

  it("reports failure when even the local sign-out fails", async () => {
    const repo = fakeRepo({ signOut: vi.fn(async () => ({ status: 500 }) as AuthRepoError) });
    expect(await signOut({ repo })).toEqual({ ok: false, revokedEverywhere: false });
  });
});
