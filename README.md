# Approval Desk

A multi-tenant invoice-approval platform: AI agents extract and validate invoices, and durable
workflows (Temporal + Zigflow) route them through human approval with SLA escalation and rollback.

**Status:** Week 1, planning and scaffolding. See [`docs/progress.md`](docs/progress.md).

## How this repo is organized
- `docs/product-brief.md`: who it is for and what is out of scope
- `docs/constitution.md`: the rules every change follows
- `docs/architecture.md`: the shape of the system
- `docs/adr/`: architecture decision records
- `docs/specs/`: one folder per feature (`spec.md`, `plan.md`, `tasks.md`)
- `CLAUDE.md`: context for AI coding assistants

## Workflow
Specs first, then plan, then small tasks, then code, then tests, then a PR.
See `docs/constitution.md`.
