import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { formatDay } from "@/features/extractions/format";
import { getPendingInvitations } from "@/features/invitations/queries";
import { getMembers } from "@/features/members/queries";
import { canChangeRole, canRemoveMember } from "@/features/members/permissions";
import { canInviteRole, canManageInvitations } from "@/features/invitations/permissions";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { ROLE_LABELS } from "@/features/organizations/roles";
import type { OrgRole } from "@/features/organizations/service";
import { Announcer } from "./announcer";
import { InviteForm } from "./invite-form";
import { LeaveButton, RemoveButton, RoleForm } from "./member-controls";
import { RevokeButton } from "./revoke-button";
import { Reveal } from "../../../reveal";

const ALL_ROLES: OrgRole[] = ["member", "approver", "admin", "owner"];

export const metadata: Metadata = { title: "Members" };

// The layout above already guarantees membership. The page needs its own <Suspense> because it
// reads request data and the layout stays mounted when navigating between pages in /[orgSlug].
export default function MembersPage({ params }: PageProps<"/[orgSlug]/settings/members">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">Members</h1>
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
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

  const user = await getCurrentUser();
  const members = await getMembers(membership.org.id);
  // The database refuses to let the last owner go. Say so up front instead of offering a button that cannot work.
  const isOnlyOwner = membership.role === "owner" && members.filter((member) => member.role === "owner").length === 1;
  const roster = (
    <section className="card flex flex-col gap-3" aria-labelledby="people-heading">
      <h2 id="people-heading" className="text-xl font-semibold">
        People
      </h2>
      <Announcer testId="people-result">
      <ul className="flex flex-col divide-y divide-line" data-testid="member-list">
        {members.map((member) => {
          const isSelf = member.userId === user?.id;
          const roleOptions = ALL_ROLES.filter(
            (role) => role === member.role || canChangeRole(membership.role, member.role, role),
          );
          const canEditRole = roleOptions.length > 1;
          // An account without an email address (for example phone-only) still needs a name on screen, and a distinct
          // one, because it also names the row's controls for screen readers.
          const label = member.email ?? `Account without an email address (${member.userId.slice(0, 8)})`;
          const testKey = member.email ?? member.userId;
          return (
            <li
              key={member.userId}
              data-testid={`member-${testKey}`}
              className="flex flex-wrap items-center justify-between gap-2 py-3"
            >
              <div className="flex flex-col">
                <span className="font-medium">
                  {label}
                  {isSelf && <span className="ml-2 text-sm text-muted">(you)</span>}
                </span>
                <span className="text-sm text-muted">
                  joined {formatDay(member.joinedAt.slice(0, 10))}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {canEditRole ? (
                  <RoleForm
                    orgSlug={membership.org.slug}
                    userId={member.userId}
                    email={label}
                    current={member.role}
                    options={roleOptions}
                  />
                ) : (
                  <span className="text-sm" data-testid={`role-${testKey}`}>
                    {ROLE_LABELS[member.role]}
                  </span>
                )}
                {isSelf ? (
                  !isOnlyOwner && <LeaveButton orgSlug={membership.org.slug} />
                ) : (
                  canRemoveMember(membership.role, member.role, false) && (
                    <RemoveButton
                      orgSlug={membership.org.slug}
                      userId={member.userId}
                      email={label}
                    />
                  )
                )}
              </div>
              {isSelf && isOnlyOwner && (
                <p className="w-full text-sm text-muted" data-testid="only-owner">
                  You are the only owner. To leave or change your role, make someone else an owner first.
                </p>
              )}
            </li>
          );
        })}
      </ul>
      </Announcer>
    </section>
  );

  if (!canManageInvitations(membership.role)) {
    return (
      <Reveal className="flex flex-col gap-8">
        {roster}
        <p className="text-sm text-muted">
          Only owners and admins can invite people to {membership.org.name}.
        </p>
      </Reveal>
    );
  }

  const pending = await getPendingInvitations(membership.org.id);
  const roles = ALL_ROLES.filter((role) => canInviteRole(membership.role, role));

  return (
    <Reveal className="flex flex-col gap-8">
      {roster}
      <section className="card flex flex-col gap-3" aria-labelledby="invite-heading">
        <h2 id="invite-heading" className="text-xl font-semibold">
          Invite someone
        </h2>
        <InviteForm orgSlug={membership.org.slug} roles={roles} />
      </section>

      <section className="card flex flex-col gap-3" aria-labelledby="pending-heading">
        <h2 id="pending-heading" className="text-xl font-semibold">
          Pending invitations
        </h2>
        <Announcer testId="pending-result">
        {pending.length === 0 ? (
          <p className="text-muted" data-testid="no-pending">
            No pending invitations.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-line" data-testid="pending-list">
            {pending.map((invitation) => (
              <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="flex flex-col">
                  <span className="font-medium">{invitation.email}</span>
                  <span className="text-sm text-muted">
                    {ROLE_LABELS[invitation.role]}
                    {" · "}
                    {invitation.expired
                      ? "expired"
                      : `expires ${formatDay(invitation.expiresAt.slice(0, 10))}`}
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
        </Announcer>
      </section>
    </Reveal>
  );
}
