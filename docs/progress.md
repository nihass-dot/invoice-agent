# Progress

Update at the end of every working session. A new session reads this first.

## Current phase
Week 1: planning and scaffolding complete. Next: implement spec 001, starting with T1.

## Done
- [x] Repo docs skeleton: constitution, brief, architecture, ADRs, spec template
- [x] Spec 001 (org and auth) finalized: spec, plan, and tasks reviewed
- [x] GitHub scaffolding: PR template, task issue template, CI (docs check + app job)

## In progress
- [ ] None

## Next
- [ ] Create GitHub repo protections (protect `main`, require CI)
- [ ] 001 T1: scaffold Next.js app and local Supabase project

## Decisions log
- No ORM: `supabase-js` + generated types (ADR 0002)
- Magic-link sign-in only; invitations are copy-link, no outbound email in MVP (spec 001)
- Invitation accept requires the signed-in email to match the invited email
- GitHub for hosting and CI

## Open questions
- LLM provider for development on free tier
- Confirm Zigflow capabilities in a spike before relying on it (ADR 0003)
