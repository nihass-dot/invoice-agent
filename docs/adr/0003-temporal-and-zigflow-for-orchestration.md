# ADR 0003: Temporal for durable workflows; Zigflow YAML only where it is safe

- Status: accepted, amended after the spike on 2026-12-30 (spec 004 T1, issue #40)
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
Use Temporal as the engine. Decided per workflow, from what the spike showed (appendix):

- **`approve-invoice` is written with the Temporal TypeScript SDK**, in the bridge service. It waits for a person while
  several deadlines run, and that is where Zigflow has gaps that lose a decision without an error.
- **Zigflow YAML may be used for a straight sequence** (HTTP calls, `if`, `try` and undo, at most one wait for a signal
  with a fixed deadline). No such workflow is planned yet, so nothing depends on Zigflow today.

The original decision was "Zigflow where it can express the workflow, otherwise the SDK". The rule stands; the spike
settled which side the approval workflow is on.

## Consequences
- Temporal is self-hosted with its own small Postgres (not Supabase) to protect free-tier quota.
- Agent logic stays in HTTP services that workflows call, so it is testable on its own.
- The bridge (TypeScript, ADR 0007) also hosts the workflow worker, so there is one language and one process fewer.
- Workflow code must not read a clock, randomness or the network itself. The SDK's sandbox and a bundle check enforce it.
- Deadlines are computed once, from the start of the wait, and every timer is measured against them.
- Look again if a newer Zigflow fixes the gaps: `workflows/spike` shows it in a minute.

## Appendix: spike results (2026-12-30)
Temporal CLI 1.11.0 (server 1.33.0), Zigflow 0.18.1 (0.18.2 had no downloadable binaries), `@temporalio/*` 1.28.0,
Node 22.18, Windows 11. Command: `npm run spike` in `workflows/spike`, 30 of 30 scenarios as described, 51 seconds.

| Capability | Zigflow | What was seen | SDK on the same stub |
| --- | --- | --- | --- |
| HTTP call | proved | Steps, retries (3 attempts on a 500) and answers as expected | works |
| Branch | proved, with a trap | `if` works, and so does `switch` to a nested `do`. `switch` to any other step passes `zigflow validate` and then hangs forever: the target is started as a child workflow that does not exist | works |
| Wait for a signal | proved in the workflow itself | Approve and reject both work. Inside a `fork` branch, see the race | works |
| Timer | partly | `wait` takes a length or a moment from the input. The deadline of a signal wait (`metadata.timeout`) must be fixed text: an expression is refused, so it cannot follow an organization's own `sla_hours` | works, from the input |
| Race between a signal and a timer | partly | A competing `fork` works with deadlines from the input, but only if the signal goes to the branch's own id (`<id>_fork_<branch>`). Sent to the workflow's id it is accepted and lost, and the run expires | works, sent to the workflow's id |
| Escalate, then keep waiting | failed | After a first signal wait times out, a second wait for the same signal never gets it: the decision is lost and the run times out. The race above is the only way round | works |
| Compensation | proved | `try`/`catch`: finalize fails 3 times, then `release` runs. State set inside `try` is not kept | works |

Also recorded:
- **Restart.** Both workers and the engine were killed mid-wait. Waiting runs continued, no step was repeated, and each
  deadline fired once, within 1.1 seconds of its original time, in Zigflow and in the SDK. A first SDK version started each timer after
  the previous step and fired much later than it should have after the crash; hence the rule on deadlines above.
- **Deterministic id.** The caller passes the workflow id. A second start with the id of a running workflow is refused
  (`WorkflowExecutionAlreadyStartedError`), which the relay treats as delivered. Ids can be used again once a run has
  closed, so the relay must also set the reuse policy to reject duplicates (not tried here).
- **The same signal twice** is harmless in both: one `post`, one `finalize`.
- **Secrets.** A header in a Zigflow HTTP call is stored readable in the workflow history, bearer token included. An SDK
  activity adds it in the worker, and the history does not contain it.
- **Validation in CI without running.** `zigflow validate` exits 1 on a bad file and needs no engine, but it does not
  find the two traps. For the SDK: type checking plus `bundleWorkflowCode` (`npm run check`).
- **Telemetry.** Zigflow sends anonymous usage data unless started with `--disable-telemetry`. Its health and metrics
  servers listen on every network interface by default (ports 3000 and 9090), and 3000 is also this app's port.
