# 009 Tasks

- [x] T1: palette, component classes, restyled pages, organization home, motion
- [x] T2: keyboard and screen reader pass of the flows nobody had tested (issue #56, rule 6)
  - Covered: create an organization, invite, copy the link, accept, change a role, remove, revoke, leave, upload, wrong and
    oversized files, download, technical details (the long SHA-256), delete. An only owner sees why they cannot leave.
  - **Not done:** listening with NVDA itself. The list for a person, each with what should be heard:

| Do this with NVDA | You should hear |
|---|---|
| Create an organization | the organization's name, heading level 1 |
| Send a bad name or email | the error, and again when you send it again |
| Create an invitation, copy its link | "Invitation created for ...", then "Link copied." |
| Accept an invitation | the organization's name, heading level 1 |
| Change a role | "... now has the role ..." |
| Remove a person, revoke an invitation | "... was removed ...", "... was revoked." |
| Leave | "You left the organization." |
| Upload a good, a wrong and a too large file | "Invoice uploaded.", or why it was refused |
| Delete an older invoice | the warning and "Cancel", then "The invoice was deleted." |
