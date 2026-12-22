import type { OrgRole } from "@/features/organizations/service";
import { canChangeRole, canRemoveMember } from "./permissions";
import { changeRoleSchema, removeMemberSchema } from "./schema";

export type Member = { userId: string; email: string; role: OrgRole; joinedAt: string };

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

export async function changeMemberRole(
  input: { orgId: unknown; userId: unknown; role: unknown },
  actor: Actor,
  deps: { repo: MemberRepo },
): Promise<MemberResult> {
  const parsed = changeRoleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_input" };
  const { orgId, userId, role } = parsed.data;

  const current = await deps.repo.findRole(orgId, userId);
  if (!current) return { ok: false, reason: "not_found" };
  if (current === role) return { ok: true };
  if (!canChangeRole(actor.role, current, role)) return { ok: false, reason: "forbidden" };

  const { changed, error } = await deps.repo.changeRole(orgId, userId, role);
  if (error || !changed) return failure(error, "forbidden"); // no row changed: RLS said no
  return { ok: true };
}

export async function removeMember(
  input: { orgId: unknown; userId: unknown },
  actor: Actor,
  deps: { repo: MemberRepo },
): Promise<MemberResult> {
  const parsed = removeMemberSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_input" };
  const { orgId, userId } = parsed.data;

  const target = await deps.repo.findRole(orgId, userId);
  if (!target) return { ok: false, reason: "not_found" };
  if (!canRemoveMember(actor.role, target, userId === actor.userId)) {
    return { ok: false, reason: "forbidden" };
  }

  const { removed, error } = await deps.repo.remove(orgId, userId);
  if (error || !removed) return failure(error, "forbidden");
  return { ok: true };
}

/** The signed-in user leaves the organization. The last owner cannot (the database enforces it). */
export async function leaveOrganization(
  input: { orgId: string },
  actor: Actor,
  deps: { repo: MemberRepo },
): Promise<MemberResult> {
  const { removed, error } = await deps.repo.remove(input.orgId, actor.userId);
  if (error || !removed) return failure(error, "forbidden");
  return { ok: true };
}
