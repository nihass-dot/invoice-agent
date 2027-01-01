# 001 Organizations and authentication

- Status: implemented
- Related ADRs: 0001 (RLS multi-tenancy), 0002 (supabase-js, no ORM)

## Goal
People can sign up, belong to one or more organizations, and only ever see data from
organizations they are members of. This is the tenancy foundation every later feature relies on.

## User stories
- As a new user, I can sign in with a magic link sent to my email, so I never manage a password.
- As a signed-in user with no organization, I can create one and become its owner.
- As an owner or admin, I can create an invitation link for an email address and role, and copy it to share.
- As an invitee, I can open the invitation link, sign in with the invited email, and join that organization.
- As a member, I can switch between organizations I belong to.
- As an owner, I can remove a member or change their role.

## Rules and behavior
1. Authentication uses Supabase Auth with **magic link (email OTP) only**. There are no passwords. First sign-in creates the account.
2. Roles: `owner`, `admin`, `approver`, `member`. An organization always has at least one owner.
3. Creating an organization requires a name (2 to 60 characters). A unique URL slug is generated from it. A user can create at most 2 organizations (counted by creator), to limit abuse and to stay inside the free storage plan.
4. **Invitations are copy-link.** The app does not send invitation emails. Creating an invitation shows a link
   (`/invite/<token>`) once, for the inviter to copy and share.
5. Invitation tokens are random and single-use. Only a hash of the token is stored. Invitations expire after 7 days and can be revoked by owner/admin.
6. An invitation can only be accepted by a signed-in user whose verified email equals the invited email (case-insensitive). A leaked link alone is not enough.
7. Only owner/admin can create or revoke invitations and remove members. Only an owner can invite an `owner`, or change or remove an owner. Admins cannot grant a role higher than their own.
8. A user can belong to multiple organizations. The active organization is part of the URL (`/[orgSlug]/...`).
9. Every tenant table carries `org_id`. RLS allows access only to members of that organization.
10. Unauthenticated users can only reach marketing, sign-in, the auth callback, and the invitation landing page (which prompts sign-in).
11. The post-sign-in redirect (`next`) must be a relative path on this site; anything else is ignored.

## Edge cases
- Inviting an email that is already a member: clear message, no invitation created.
- Creating a second pending invitation for the same org and email: the earlier one is revoked and replaced.
- Accepting an expired, revoked, or already-used invitation: clear error, no membership created.
- Signed in with a different email than the invited one: clear error that names the invited email domain only, not the full address.
- The last owner tries to leave, be removed, or be demoted: blocked with an explanation. The members page tells an only owner so up front and offers no leave button.
- Two organizations generate the same slug: append a short random suffix.
- Magic link opened on another device or after expiry: show a friendly "request a new link" page.
- A user opens the link for an organization they are already in: redirect into the organization.

## Acceptance criteria
- Given an unauthenticated visitor, when they open `/acme/invoices`, then they are redirected to sign-in.
- Given a visitor who submits their email on the sign-in page, when the form succeeds, then a magic link is requested and the page says to check email.
- Given user A in org X only, when A requests rows from org Y, then no rows are returned (RLS policy test, for every tenant table).
- Given a signed-in user with no organization, when they create "Acme", then an organization and an `owner` membership exist.
- Given an owner, when they create an invitation for `b@example.com` as `member`, then a pending invitation exists, expires in 7 days, only its token hash is stored, and the raw link is shown once.
- Given a valid invitation, when a user signed in as `b@example.com` accepts it, then a membership with that role exists and the invitation is marked used.
- Given a valid invitation for `b@example.com`, when a user signed in as `c@example.com` opens it, then no membership is created.
- Given an expired, revoked, or used invitation, when it is accepted, then no membership is created.
- Given a `member` or `approver`, when they try to create an invitation, remove a member, or change a role, then the action is rejected.
- Given an `admin`, when they try to invite an `owner` or change an owner's role, then the action is rejected.
- Given the only owner, when they try to leave or be demoted, then the action is rejected.
- Given a `next` parameter pointing to another site, when sign-in completes, then the user lands on the default page, not the external site.

## Out of scope
Passwords and password reset, social login, SSO/SAML, sending invitation emails, billing, per-seat limits,
audit-log UI (later), custom email templates, account deletion.

## Resolved decisions
- Sign-in method: magic link only (no password flows).
- Invitations: copy-link in the UI, no outbound invitation email in the MVP.

## Added on 2027-01-01 (audit)
- Invitations are created only through `create_invitation`: at most 50 per organization and UTC day.
- An invitation stops working if its sender is no longer allowed to send it (removed, or demoted).
- Changes to members, roles and approval settings are recorded in `org_events` (append-only; owners and admins read it;
  no screen shows it yet).

## Open questions
- None blocking. Revisit invitation emails when custom SMTP is configured.
