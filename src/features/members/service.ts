import type { OrgRole } from "@/features/organizations/service";
import { canChangeRole, canRemoveMember } from "./permissions";
import { changeRoleSchema, removeMemberSchema } from "./schema";

/** `email` is null when the account has no email address (for example a phone-only account): show a fallback. */
export type Member = { userId: string; email: string | null; role: OrgRole; joinedAt: string };

/** What the service needs from the data layer. Implemented in repo.ts, faked in tests. */
export interface MemberRepo {
  /** The roster with emails (`list_members`). Throws on DB errors. */
  list(orgId: string): Promise<Member[]>;
  /** A member's current role, or null if they are not in the organization. Throws on DB errors. */
  findRole(orgId: string, userId: string): Promise<OrgRole | null>;
  changeRole(
    orgId: string,
    userId: string,
    role: OrgRole,
  ): Promise<{ changed: boolean; error: { message?: string } | null }>;
  remove(
    orgId: string,
    userId: string,
  ): Promise<{ removed: boolean; error: { message?: string } | null }>;
}

/** The signed-in user and their verified role in the organization (looked up by the action). */
export type Actor = { userId: string; role: OrgRole };

export type MemberResult =
  | { ok: true }
  | { ok: false; reason: "invalid_input" | "forbidden" | "not_found" | "last_owner" | "unavailable" };

export async function listMembers(
  input: { orgId: string },
  deps: { repo: MemberRepo },
): Promise<Member[]> {
  return deps.repo.list(input.orgId);
}

/** The database raises `last_owner` when a change would leave an organization without an owner. */
function failure(error: { message?: string } | null, fallback: "forbidden" | "unavailable"): MemberResult {
  if (error?.message === "last_owner") return { ok: false, reason: "last_owner" };
  return { ok: false, reason: error ? "unavailable" : fallback };
}

const UNAVAILABLE: MemberResult = { ok: false, reason: "unavailable" };

export async function changeMemberRole(
  input: { orgId: unknown; userId: unknown; role: unknown },
  actor: Actor,
  deps: { repo: MemberRepo },
): Promise<MemberResult> {
  const parsed = changeRoleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_input" };
  const { orgId, userId, role } = parsed.data;

  try {
    const current = await deps.repo.findRole(orgId, userId);
    if (!current) return { ok: false, reason: "not_found" };
    // Permission first, so posting the current role is never a silent success for someone who could not change it.
    if (!canChangeRole(actor.role, current, role)) return { ok: false, reason: "forbidden" };
    // Allowed, and already so: done, with nothing to write.
    if (current === role) return { ok: true };

    const { changed, error } = await deps.repo.changeRole(orgId, userId, role);
    if (error || !changed) return failure(error, "forbidden"); // no row changed: RLS said no
    return { ok: true };
  } catch {
    // The database could not be reached (findRole throws on errors). Nothing was changed.
    return UNAVAILABLE;
  }
}

export async function removeMember(
  input: { orgId: unknown; userId: unknown },
  actor: Actor,
  deps: { repo: MemberRepo },
): Promise<MemberResult> {
  const parsed = removeMemberSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_input" };
  const { orgId, userId } = parsed.data;

  try {
    const target = await deps.repo.findRole(orgId, userId);
    if (!target) return { ok: false, reason: "not_found" };
    if (!canRemoveMember(actor.role, target, userId === actor.userId)) {
      return { ok: false, reason: "forbidden" };
    }

    const { removed, error } = await deps.repo.remove(orgId, userId);
    if (error || !removed) return failure(error, "forbidden");
    return { ok: true };
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * The signed-in user leaves the organization. A failure says why: `last_owner` (they are the only owner; the database
 * enforces it), `not_found` (they are no longer a member), `forbidden` (the database refused for another reason) or
 * `unavailable` (the database could not be reached, or answered with an unexpected error).
 */
export async function leaveOrganization(
  input: { orgId: string },
  actor: Actor,
  deps: { repo: MemberRepo },
): Promise<MemberResult> {
  try {
    const { removed, error } = await deps.repo.remove(input.orgId, actor.userId);
    if (error) return failure(error, "unavailable");
    if (removed) return { ok: true };
    // No row was deleted: either it is already gone, or the database said no.
    const still = await deps.repo.findRole(input.orgId, actor.userId);
    return { ok: false, reason: still ? "forbidden" : "not_found" };
  } catch {
    return UNAVAILABLE;
  }
}
