import type { Database } from "@/lib/db/database.types";
import { createOrgSchema, orgSlugSchema } from "./schema";

export type OrgRole = Database["public"]["Enums"]["org_role"];
export type OrgSummary = { id: string; name: string; slug: string };
export type Membership = { org: OrgSummary; role: OrgRole };

/** What the service needs from the data layer. Implemented in repo.ts, faked in tests. */
export interface OrgRepo {
  createOrganization(
    name: string,
  ): Promise<{ org: OrgSummary | null; error: { message?: string } | null }>;
  /** The caller's membership in the organization with this slug, or null. Throws on DB errors. */
  findMembership(slug: string, userId: string): Promise<Membership | null>;
  /** Every organization the user belongs to, with their role. Throws on DB errors. */
  listForUser(userId: string): Promise<Membership[]>;
}

export type CreateOrganizationResult =
  | { ok: true; org: OrgSummary }
  | { ok: false; reason: "invalid_name" | "not_authenticated" | "limit_reached" | "unavailable" };

/** Creates an organization with the caller as its owner (atomic, in the `create_organization` RPC). */
export async function createOrganization(
  input: { name: unknown },
  deps: { repo: OrgRepo },
): Promise<CreateOrganizationResult> {
  const parsed = createOrgSchema.safeParse({ name: input.name });
  if (!parsed.success) return { ok: false, reason: "invalid_name" };

  let created: Awaited<ReturnType<OrgRepo["createOrganization"]>>;
  try {
    created = await deps.repo.createOrganization(parsed.data.name);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  const { org, error } = created;
  if (error) {
    // The database raises stable message codes (see the migration).
    if (error.message === "invalid_organization_name") return { ok: false, reason: "invalid_name" };
    if (error.message === "not_authenticated") return { ok: false, reason: "not_authenticated" };
    if (error.message === "organization_limit_reached") return { ok: false, reason: "limit_reached" };
    return { ok: false, reason: "unavailable" };
  }
  if (!org) return { ok: false, reason: "unavailable" };
  return { ok: true, org };
}

/**
 * The caller's membership for a URL slug. A non-member and a missing organization both return
 * null, so the response cannot be used to find out which organizations exist. RLS enforces the
 * same rule in the database; this is the application-level check.
 */
export async function findMembership(
  input: { slug: string; userId: string },
  deps: { repo: OrgRepo },
): Promise<Membership | null> {
  if (!orgSlugSchema.safeParse(input.slug).success) return null;
  return deps.repo.findMembership(input.slug, input.userId);
}

/** The organizations a user belongs to (for the switcher), sorted by name. Only their own. */
export async function listMyOrganizations(
  input: { userId: string },
  deps: { repo: OrgRepo },
): Promise<Membership[]> {
  const rows = await deps.repo.listForUser(input.userId);
  return [...rows].sort((a, b) => a.org.name.localeCompare(b.org.name, undefined, { sensitivity: "base" }));
}
