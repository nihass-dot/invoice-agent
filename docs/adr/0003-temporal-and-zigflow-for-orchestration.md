# ADR 0003: Temporal for durable workflows, authored in Zigflow YAML

- Status: proposed (confirm after a phase-1 spike)
- Date: 2026-12-21

## Context
Invoice approval is long-running: it waits on humans for days, needs timers and retries, and
must undo earlier steps on failure. Doing this inside Next.js request handlers is fragile.

## Options considered
1. **Temporal with SDK code (Python/Go/TS):** most flexible; more code to write.
2. **Temporal via Zigflow (YAML, Serverless Workflow spec):** declarative workflows, less
   boilerplate; young project, a subset of the spec, thinner docs.
3. **Queue + cron + status columns:** simple, but we would re-implement retries, timers, signals.

## Decision
Use Temporal as the engine and author workflows in Zigflow YAML where it can express them.
Fall back to a Temporal SDK for any step or workflow Zigflow cannot express.
Verify the exact YAML schema and supported task types against the current Zigflow docs first.

## Consequences
- Temporal is self-hosted with its own small Postgres (not Supabase) to protect free-tier quota.
- Agent logic stays in HTTP services that workflows call, so it is testable on its own.
- Spike goal: one workflow with HTTP call, branch, wait-for-signal, timer, and compensation.
  If any of these fails in Zigflow, record it here and use the SDK fallback.
