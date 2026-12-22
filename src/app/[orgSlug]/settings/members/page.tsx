import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getPendingInvitations } from "@/features/invitations/queries";
import { canInviteRole, canManageInvitations } from "@/features/invitations/permissions";
import { getMembershipForSlug } from "@/features/organizations/queries";
import type { OrgRole } from "@/features/organizations/service";
import { InviteForm } from "./invite-form";
import { RevokeButton } from "./revoke-button";

const ALL_ROLES: OrgRole[] = ["member", "approver", "admin", "owner"];

// The layout above already guarantees membership. The page needs its own <Suspense> because it
// reads request data and the layout stays mounted when navigating between pages in /[orgSlug].
export default function MembersPage({ params }: PageProps<"/[orgSlug]/settings/members">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">Members</h1>
      <Suspense fallback={<p className="text-zinc-500">Loading...</p>}>
        <Invitations params={params} />
      </Suspense>
    </main>
  );
}

async function Invitations({
  params,
}: {
  params: PageProps<"/[orgSlug]/settings/members">["params"];
}) {
  const { orgSlug } = await params;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) notFound();

  if (!canManageInvitations(membership.role)) {
    return (
      <p className="text-zinc-600 dark:text-zinc-400">
        Only owners and admins can invite people to {membership.org.name}.
      </p>
    );
  }

  const pending = await getPendingInvitations(membership.org.id);
  const roles = ALL_ROLES.filter((role) => canInviteRole(membership.role, role));

  return (
    <>
      <section className="flex flex-col gap-3" aria-labelledby="invite-heading">
        <h2 id="invite-heading" className="text-xl font-semibold">
          Invite someone
        </h2>
        <InviteForm orgSlug={membership.org.slug} roles={roles} />
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="pending-heading">
        <h2 id="pending-heading" className="text-xl font-semibold">
          Pending invitations
        </h2>
        {pending.length === 0 ? (
          <p className="text-zinc-600 dark:text-zinc-400" data-testid="no-pending">
            No pending invitations.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-zinc-200 dark:divide-zinc-800" data-testid="pending-list">
            {pending.map((invitation) => (
              <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="flex flex-col">
                  <span className="font-medium">{invitation.email}</span>
                  <span className="text-sm text-zinc-600 dark:text-zinc-400">
                    {invitation.role}
                    {" · "}
                    {invitation.expired
                      ? "expired"
                      : `expires ${invitation.expiresAt.slice(0, 10)}`}
                  </span>
                </div>
                <RevokeButton
                  orgSlug={membership.org.slug}
                  invitationId={invitation.id}
                  email={invitation.email}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
