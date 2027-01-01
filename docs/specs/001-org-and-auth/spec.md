# 001 Organizations and authentication

- Status: implemented
- Related ADRs: 0001 (RLS multi-tenancy), 0002 (supabase-js, no ORM)

## Goal
People can sign up, belong to one or more organizations, and only ever see data from
organizations they are members of. This is the tenancy foundation every later feature relies on.

## User stories
- As a new user, I can sign in with a code or a link sent to my email, so I never manage a password.
- As a signed-in user with no organization, I can create one and become its owner.
- As an owner or admin, I can create an invitation link for an email address and role, and copy it to share.
- As an invitee, I can open the invitation link, sign in with the invited email, and join that organization.
- As a member, I can switch between organizations I belong to.
- As an owner, I can remove a member or change their role.

## Rules and behavior
1. Authentication uses Supabase Auth with an **emailed one-time code or link only**. There are no passwords, and one set through Supabase's own API is refused. First sign-in creates the account.
   The email carries a code to type on the sign-in page and a link to our page `/auth/confirm`. They are one token: each works once, and using one uses up the other. Opening the link signs nobody in, because mail scanners open links; pressing the button on the page does. Both work on any device.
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
- A wrong, used or expired code or link: one message that says so and offers a new email. It is the same when the address has no account.
- Link opened by a mail scanner first: the person can still use the link and the code.
- A user opens the link for an organization they are already in: redirect into the organization.

## Acceptance criteria
- Given an unauthenticated visitor, when they open `/acme/invoices`, then they are redirected to sign-in.
- Given a visitor who submits their email on the sign-in page, when the form succeeds, then an email with a code and a link is requested, and the page says to check email and has a field for the code.
- Given a sign-in email, when its link is only opened, then nobody is signed in and the link still works; when its button is pressed in any browser, then that browser is signed in.
- Given a sign-in email, when its code is typed, then the person lands on the page they asked for; a wrong code is refused with a generic message.
- Given an account with a password (made through Supabase's API), when someone signs in with the password, then no session is given, also after the address was confirmed.
- Given any page, when the browser loads it, then nothing it needs is blocked by the Content-Security-Policy, and scripts and connections to other sites are.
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
audit-log UI (later), account deletion.

## Resolved decisions
- Sign-in method: emailed code or link only (no password flows).
- Invitations: copy-link in the UI, no outbound invitation email in the MVP.

## Added on 2027-01-01 (audit)
- Invitations are created only through `create_invitation`: at most 50 per organization and UTC day.
- An invitation stops working if its sender is no longer allowed to send it (removed, or demoted).
- Changes to members, roles and approval settings are recorded in `org_events` (append-only; owners and admins read it;
  no screen shows it yet).

## Added on 2027-01-02 (sign-in email, passwords, browser protection)
**What a code can withstand.** A code has 6 digits and works for 15 minutes. Supabase counts wrong codes per IP address (30
at once, then 30 per 5 minutes) and not per account, so about 120 guesses fit into one code's life from one address: a 1 in
8,000 chance. Our own limit (spec 008) is stricter, but somebody can call Supabase directly and then only Supabase's limit
applies. An attacker with many addresses or a lot of time gets further. Eight digits make it 100 times harder; the form
accepts 6 to 10, so that is a setting (`docs/dev-setup.md`).

**Accepted with a link that works on any device.** Somebody can send you the link from their own sign-in email; pressing its
button signs you in to their account. The button makes this a deliberate step, the page
warns when you are already signed in, and every page of an organization names the account.

**Passwords.** Supabase has no switch for them. A database function called before every token (the Custom Access Token hook)
refuses `password` sign-ins. A password can still be stored in Supabase's tables; it opens nothing while the hook is on.

**Browser protection.** A Content-Security-Policy limits scripts, connections, images, fonts and forms to this site and
forbids workers, frames and plugins. **Remaining gap:** scripts are allowed inline (`'unsafe-inline'`), because the pages are
prerendered and cannot carry a per-request nonce. An attacker who manages to inject markup could therefore run an inline
script; the policy stops it from loading code from other sites and from sending data out with `fetch`, a form or an image,
but not from acting as the person inside this app or from navigating away with data in the address. Styles are allowed
inline too. React's escaping stays the first protection, and the session cookie is not readable by scripts.

## Open questions
- None blocking. Revisit invitation emails when custom SMTP is configured.
