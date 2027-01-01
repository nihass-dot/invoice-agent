import { describe, expect, it, vi } from "vitest";
import {
  acceptInvitation,
  createInvitation,
  listPendingInvitations,
  revokeInvitation,
  type InvitationRepo,
} from "./service";
import { hashInvitationToken } from "./token";

const orgId = "11111111-1111-4111-8111-111111111111";
const stored = {
  id: "22222222-2222-4222-8222-222222222222",
  email: "b@example.com",
  role: "member" as const,
  expiresAt: "2027-01-01T00:00:00Z",
};

function fakeRepo(overrides: Partial<InvitationRepo> = {}): InvitationRepo {
  return {
    create: vi.fn(async () => ({ invitation: stored, error: null })),
    listPending: vi.fn(async () => []),
    revoke: vi.fn(async () => ({ revoked: true, error: null })),
    accept: vi.fn(async () => ({ accepted: { orgSlug: "acme", role: "member" as const }, error: null })),
    ...overrides,
  };
}

const appUrl = "http://localhost:3000";
const input = { orgId, email: "B@Example.com", role: "member" };

describe("createInvitation", () => {
  it("sends only the hash to the repo and returns a link built from the raw token", async () => {
    const repo = fakeRepo();
    const result = await createInvitation(input, "owner", { repo, appUrl, generateToken: () => "tok-123" });

    expect(result).toEqual({
      ok: true,
      invitation: stored,
      link: "http://localhost:3000/invite/tok-123",
    });
    expect(repo.create).toHaveBeenCalledWith({
      orgId,
      email: "b@example.com",
      role: "member",
      tokenHash: hashInvitationToken("tok-123"),
    });
    // The raw token must never reach the repo.
    expect(JSON.stringify(vi.mocked(repo.create).mock.calls)).not.toContain("tok-123");
  });

  it("builds the link on the configured origin only", async () => {
    const result = await createInvitation(input, "owner", {
      repo: fakeRepo(),
      appUrl: "https://app.example.com/some/path?x=1",
      generateToken: () => "t",
    });
    expect(result).toMatchObject({ link: "https://app.example.com/invite/t" });
  });

  it("refuses invalid input without calling the repo", async () => {
    for (const bad of [{ ...input, email: "nope" }, { ...input, role: "boss" }, { ...input, orgId: "x" }]) {
      const repo = fakeRepo();
      expect(await createInvitation(bad, "owner", { repo, appUrl })).toEqual({ ok: false, reason: "invalid_input" });
      expect(repo.create).not.toHaveBeenCalled();
    }
  });

  it("refuses callers who may not invite that role, before touching the repo", async () => {
    const cases = [
      ["member", "member"],
      ["approver", "member"],
      ["admin", "owner"],
    ] as const;
    for (const [actor, role] of cases) {
      const repo = fakeRepo();
      const result = await createInvitation({ ...input, role }, actor, { repo, appUrl });
      expect(result, `${actor} -> ${role}`).toEqual({ ok: false, reason: "forbidden" });
      expect(repo.create).not.toHaveBeenCalled();
    }
  });

  it("maps database error codes to stable reasons", async () => {
    const cases = [
      ["forbidden", "forbidden"],
      ["already_member", "already_member"],
      ["invitation_limit", "limit"],
      ["invalid_email", "invalid_input"],
      ["invalid_token_hash", "unavailable"],
      ["not_authenticated", "not_authenticated"],
      ["boom", "unavailable"],
    ] as const;
    for (const [message, reason] of cases) {
      const repo = fakeRepo({ create: vi.fn(async () => ({ invitation: null, error: { message } })) });
      expect(await createInvitation(input, "owner", { repo, appUrl })).toEqual({ ok: false, reason });
    }
  });

  it("treats an empty successful answer as unavailable and returns no link", async () => {
    const repo = fakeRepo({ create: vi.fn(async () => ({ invitation: null, error: null })) });
    expect(await createInvitation(input, "owner", { repo, appUrl })).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("listPendingInvitations", () => {
  it("returns what the repo returns for the organization", async () => {
    const rows = [{ id: "i1", email: "a@example.com", role: "admin" as const, createdAt: "x", expiresAt: "y" }];
    const repo = fakeRepo({ listPending: vi.fn(async () => rows) });
    expect(await listPendingInvitations({ orgId }, { repo })).toEqual(rows);
    expect(repo.listPending).toHaveBeenCalledWith(orgId);
  });
});

describe("revokeInvitation", () => {
  const invitationId = stored.id;

  it("revokes by id within the organization", async () => {
    const repo = fakeRepo();
    expect(await revokeInvitation({ orgId, invitationId }, "admin", { repo })).toEqual({ ok: true });
    expect(repo.revoke).toHaveBeenCalledWith(orgId, invitationId);
  });

  it("refuses roles that may not manage invitations without calling the repo", async () => {
    for (const actor of ["approver", "member"] as const) {
      const repo = fakeRepo();
      expect(await revokeInvitation({ orgId, invitationId }, actor, { repo })).toEqual({ ok: false, reason: "forbidden" });
      expect(repo.revoke).not.toHaveBeenCalled();
    }
  });

  it("reports an invitation that is gone, already handled, or not the caller's to revoke", async () => {
    const repo = fakeRepo({ revoke: vi.fn(async () => ({ revoked: false, error: null })) });
    expect(await revokeInvitation({ orgId, invitationId }, "owner", { repo })).toEqual({ ok: false, reason: "not_found" });
  });

  it("rejects a malformed id and maps repo errors", async () => {
    const repo = fakeRepo();
    expect(await revokeInvitation({ orgId, invitationId: "x" }, "owner", { repo })).toEqual({ ok: false, reason: "not_found" });
    expect(repo.revoke).not.toHaveBeenCalled();

    const failing = fakeRepo({ revoke: vi.fn(async () => ({ revoked: false, error: { message: "boom" } })) });
    expect(await revokeInvitation({ orgId, invitationId }, "owner", { repo: failing })).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("acceptInvitation", () => {
  const token = "A".repeat(43);

  it("passes the raw token to the repo and returns where to go", async () => {
    const repo = fakeRepo();
    expect(await acceptInvitation({ token }, { repo })).toEqual({ ok: true, orgSlug: "acme", role: "member" });
    expect(repo.accept).toHaveBeenCalledWith(token);
  });

  it("rejects a malformed token without calling the repo", async () => {
    for (const bad of ["", "x", "a b".repeat(20), null, undefined, 5]) {
      const repo = fakeRepo();
      expect(await acceptInvitation({ token: bad }, { repo })).toEqual({ ok: false, reason: "invalid_link" });
      expect(repo.accept).not.toHaveBeenCalled();
    }
  });

  it("maps database codes to reasons and carries only the allowed details", async () => {
    const fail = (message: string, details?: string) =>
      fakeRepo({ accept: vi.fn(async () => ({ accepted: null, error: { message, details } })) });
    const run = (repo: InvitationRepo) => acceptInvitation({ token }, { repo });

    expect(await run(fail("invitation_not_found"))).toEqual({ ok: false, reason: "not_found" });
    expect(await run(fail("invitation_email_mismatch", "corp.example.org"))).toEqual({
      ok: false, reason: "wrong_email", domain: "corp.example.org",
    });
    expect(await run(fail("invitation_used"))).toEqual({ ok: false, reason: "used" });
    expect(await run(fail("invitation_revoked"))).toEqual({ ok: false, reason: "revoked" });
    expect(await run(fail("invitation_expired"))).toEqual({ ok: false, reason: "expired" });
    expect(await run(fail("already_member", "acme"))).toEqual({ ok: false, reason: "already_member", orgSlug: "acme" });
    expect(await run(fail("not_authenticated"))).toEqual({ ok: false, reason: "not_authenticated" });
    expect(await run(fail("boom"))).toEqual({ ok: false, reason: "unavailable" });
  });

  it("never passes on anything that looks like a full email address", async () => {
    const repo = fakeRepo({
      accept: vi.fn(async () => ({
        accepted: null,
        error: { message: "invitation_email_mismatch", details: "someone@corp.example.org" },
      })),
    });
    // A malformed detail is dropped rather than shown.
    expect(await acceptInvitation({ token }, { repo })).toEqual({ ok: false, reason: "wrong_email", domain: null });
  });

  it("falls back safely when an expected detail is missing or malformed", async () => {
    const mismatch = fakeRepo({ accept: vi.fn(async () => ({ accepted: null, error: { message: "invitation_email_mismatch" } })) });
    expect(await acceptInvitation({ token }, { repo: mismatch })).toEqual({ ok: false, reason: "wrong_email", domain: null });

    const member = fakeRepo({ accept: vi.fn(async () => ({ accepted: null, error: { message: "already_member", details: "../evil" } })) });
    expect(await acceptInvitation({ token }, { repo: member })).toEqual({ ok: false, reason: "already_member", orgSlug: null });
  });

  it("treats an empty successful answer as unavailable", async () => {
    const repo = fakeRepo({ accept: vi.fn(async () => ({ accepted: null, error: null })) });
    expect(await acceptInvitation({ token }, { repo })).toEqual({ ok: false, reason: "unavailable" });
  });
});
