# Product brief (draft, edit me)

## Problem
Small businesses approve vendor invoices over email and spreadsheets. Approvals stall, get lost,
or are paid twice, and there is no audit trail.

## Users
- **Submitter**: uploads invoices (accounts clerk, office manager).
- **Approver**: reviews flagged invoices (finance manager, owner).
- **Admin/Owner**: manages the organization, members and approval rules.

## Job to be done
"When a vendor invoice arrives, get it checked and approved correctly and on time, with a record of who decided what."

## MVP scope
- Sign up, create an organization, invite members
- Upload an invoice (PDF/PNG); an agent extracts vendor, total, due date
- Rules decide auto-approve vs. needs human approval (amount threshold, confidence)
- Approver screen; SLA timer escalates after 48 hours
- Run timeline and audit log per invoice
- Demo: kill a worker mid-run and the workflow resumes

## Out of scope (for now)
Real payments (simulated ledger step), real Stripe billing, mobile apps, multi-language,
visual workflow builder, bulk import.

## Success measures
- Extraction accuracy on a 20-invoice labelled set (target to be set after first run)
- Median time from upload to decision
- Cost per invoice (LLM + infra)
- Zero cross-tenant data access in policy tests

## Open questions
- Which LLM provider for dev/demo on free tier?
- ~~Email intake in MVP or later?~~ Decided 2026-12-25: later, not in the MVP (ADR 0008). Invoices arrive only through the upload page.
