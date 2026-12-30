# 004 Tasks

One task per working session. Tick a task only when its tests pass. See `plan.md` for design.
Resolve the spec's open questions (status `reviewed`) before starting T1. T1 is a spike and writes no product code; every
later task starts only after T1 has named, for each of the five capabilities, what runs in Zigflow and what runs in the
Temporal SDK.

- [x] **T1: Spike: what Zigflow can do (no product code)**
  - Install the Temporal CLI and Zigflow locally; read the current Zigflow documentation and its schema first (the
    capability list in this spec is a hypothesis). Build `workflows/spike/` with one small workflow: an HTTP call to a
    stub server, a branch on its answer, a wait for a signal, a timer raced against that signal, and a compensation step
    when a later step fails. Run it against `temporal server start-dev`, send a signal, let a timer fire, kill and
    restart the worker mid-wait, and force the failing step.
  - Done when: a report (an appendix of ADR 0003, with the exact versions, commands and observed results) says for each of
    **HTTP call, branch, wait for a signal, timer (and a race between a signal and a timer), compensation** whether
    Zigflow proved it, partly proved it (and the gap), or failed; for any gap it names the Temporal TypeScript SDK
    fallback and shows it working on the same stub. The report also records: worker restart resumes the wait; how a
    workflow is started with a deterministic id; whether the same signal sent twice is harmless; how a workflow is
    validated in CI without running it. ADR 0003 is accepted or amended, and ADR 0007 is accepted or revised from what
    was learned. The spike files stay under `workflows/spike/` with a README.
  - Result (2026-12-30): `approve-invoice` uses the Temporal TypeScript SDK. For the later tasks: T4 builds the steps as
    functions the worker calls (no HTTP endpoints, no activity secret); T5 to T7 write the workflow in
    `services/bridge/src/workflows/`; deadlines are fixed once, never chained; the CI check is type checking plus a
    bundle of the workflow code.
- [x] **T2: Database: statuses, tables, user-facing functions**
  - Two migrations: the new `invoice_status` values (alone), then `invoice_extractions.recorded_by`, `approval_settings`,
    `approval_runs`, `approval_tasks`, `approval_decisions`, `workflow_outbox`, `ledger_entries`, `audit_log`, RLS,
    grants, the append-only guards, and `update_approval_settings`, `get_approval_settings`, `decide_approval`,
    `request_reextraction`, `reopen_invoice`, `list_approval_tasks`, `list_timeline`, `enqueue_approval_run`. Regenerate
    types. The upload is **not** changed yet.
  - Done when: new pgTAP files cover isolation between organizations for every table, no direct writes, every function
    and error code, `decide_approval` for each role, uploader, owner exception, second decision, stale extraction and a
    removed member, settings ranges, outbox dedupe, `audit_log` refuses update and delete for every role, delete refused
    in every status past `uploaded`; `11-tenant-table-rules.test.sql` still passes. Mutation-check: a decision without
    the role check, without the uploader rule, a missing unique key on decisions, an audit table with an update grant,
    and the stale-extraction check.
- [x] **T3: Database: workflow-only functions and `rules.v1`**
  - `wf_claim_outbox`, `wf_mark_delivered`, `wf_start_run`, `wf_run_state`, `wf_start_extraction`, `wf_record_extraction`,
    `wf_fail_extraction`, `wf_evaluate_rules`, `wf_create_task`, `wf_escalate`, `wf_expire`, `wf_ledger`,
    `wf_finalize`, `wf_note`; not executable by `authenticated` or `anon`.
  - Left for this task by T2: `wf_start_run` copies the organization's settings onto the run again, so a change made while
    the run waited to start counts (rule 4); recording a repeat reading must set `approval_tasks.extraction_id` in the same transaction
    (that is what makes an older reading `stale_extraction`); a run with `reopened` always needs a person; the limit of
    100 runs started per organization and UTC day (rule 21) belongs in `wf_claim_outbox`, so that runs over it wait for the
    next day and an upload never fails; no ledger entry for a missing or negative total. Lock the run first, then the task.
  - Done when: pgTAP covers every rule reason and boundary (one minor unit over the limit, confidence 0.899 against 0.90,
    other currency, zero total, missing total, `needs_review`, member-recorded result never auto-approved, auto-approve
    off), ledger idempotency and the sum-to-zero check, the workflow-actor extraction keeps the per-invoice and daily
    limits, `authenticated` and `anon` cannot execute any `wf_*` function, every `wf_*` refuses a run of another
    organization's invoice id. Mutation-check: `>=` for `>`, the recorder check, an idempotency key left out, a missing
    `revoke`.
- [x] **T4: Bridge service skeleton: relay, activities, allowlist (no Temporal yet)**
  - `services/bridge/` (TypeScript, its own `package.json`, lint, typecheck, tests, README, CI job): config validation,
    the database wrapper that can call only the allowlisted `wf_*` functions and one invoice-file download, the outbox
    relay against an interface for "start" and "signal" (a fake in tests), the steps as plain functions (T1 dropped the HTTP
    endpoints, and with them the shared secret and the body cap), the agent client (moved from the web app's contract, same limits), a reconciler stub.
  - Done when: tests cover a wrapper that rejects any other function name, relay claim and mark with a crash in between
    (redelivery is harmless), every activity idempotent on repeat, nothing
    logged. Guardrails: the service key name appears only under `services/bridge/`; the agent URL and token only in the
    bridge's agent client (the web app's guardrail is updated in T10, not before).
- [x] **T5: Workflow, part 1: start, extract, decide, hold, auto path, reject**
  - Left for this task by T4: the `Engine` in `services/bridge/src/engine.ts` with Temporal, and a real start command.
    `StepError.retryable` decides whether Temporal retries a step. A reading that failed with `tryAgain` gets a new step name,
    at most 3 in all; one refused as `run_in_progress` is retried for up to 5 minutes, then `noteBusy`. Signals can arrive twice:
    a decision is looked up with `runState`, a repeat request is recognised by its `requestId`.
    Give `readInvoice` a time limit above its worst case: 45 s for the agent and 10 s for each of up to 5 other calls.
  - A CI job that installs the Temporal CLI and runs `temporal server start-dev`; the real relay and worker against it;
    `approve-invoice` up to the rules, the hold, the auto-approval, and a person's rejection (a signal for now).
  - Done when: engine tests (real Temporal, real local Supabase, real agent with the fake provider) cover auto approval
    with each reason that blocks it, rejection releasing the hold, the extraction failing into `extraction_failed`, a
    duplicate start and a duplicate signal doing nothing extra. Mutation-check: skipping the rules call, an
    unconditional auto-approval, a `hold` without its key, no `release` on reject.
- [x] **T6: Workflow, part 2: waiting for a person, SLA timers, escalation, expiry, repeat reading**
  - Left for this task by T5: a run waits for a person without a deadline for now, and a `re_extract` signal has no handler yet.
    `WORKFLOW_TIME_SCALE` and its production guard exist (they shorten the waits between readings); scale the SLA with it as well.
    `readUntilDone` takes the step's name, so a repeat reading can use the request's id.
  - The wait with `due_soon`, `overdue` plus escalation, `expired`; `re_extract` mid-wait; `WORKFLOW_TIME_SCALE` with its
    production guard.
  - Done when: engine tests with short timers cover approval before and after `overdue`, expiry (never an approval),
    escalation stamped once, a repeat reading not restarting the clock, and the approver's older reading refused
    (`stale_extraction`). Guardrail: the time scale is refused when `NODE_ENV` is production.
- [ ] **T7: Workflow, part 3: compensation and resilience**
  - Left for this task by T6: a deadline step (`noteDueSoon`, `escalate`, `expire`) that fails for good fails the workflow too. A
    repeated reading that fails does not: the person still has the earlier one. Restarting the
    worker in the middle of a wait is still to be tested; the deadlines come from the task's row, so they should not move.
  - Left for this task by T5: a step that fails for good fails the workflow and leaves its run `running`. Until this task is done,
    do not start the bridge against real data.
  - Left for this task by T3: a function that lists active runs (the bridge cannot read the tables), covering delivered but
    not started, `running` and `awaiting_human`; and read `wf_run_state` before compensating, because a finalize whose answer
    was lost has already finished the run (`release` then says `already_finished`, which is an answer, not a failure).
  - Compensation on a permanent finalize failure, the reconciler for `running` runs with no workflow, restart handling.
  - Done when: engine tests kill and restart the worker mid-timer and mid-wait and the deadlines fire once at the original
    times; stop the engine during enqueue and the run starts after it is back; a forced finalize failure leaves a
    `release`, `needs_attention` and a zero sum; the reconciler ends an orphan; a hostile invoice sample never changes any
    rule input. Mutation-check: compensation skipped, compensation not idempotent, a timer restarted after a restart.
- [ ] **T8: Web: settings, approver queue, task page, decisions**
  - `src/features/approvals/`, `settings/approvals`, `approvals` and the task page; actions with Zod and role checks (and
    RLS behind them); every message in plain words; keyboard and screen-reader behaviour like spec 003's panel.
  - Done when: unit tests for schema, service, messages; integration tests for each role, the uploader rule, a second
    decision, a stale reading, a removed member, another organization; browser tests for approve, reject with a reason,
    the `member` view, HTML in a name as text, keyboard use. Review for the cache-components rules (request data inside
    `<Suspense>`), a build with and without `.env.local`.
- [ ] **T9: Web: timeline and statuses on the invoice pages**
  - The timeline panel (from `list_timeline`), statuses in the invoice list and page, the escalation highlight for owners
    and admins, "waiting to start" for an undelivered run, the repeat-reading request (calls `request_reextraction`; the
    spec 003 button path still exists until T10).
  - Done when: browser and unit tests cover each timeline event, the actor labels (`self_approved`, automatic), no invoice
    text in entries, deletion unavailable past `uploaded`.
- [ ] **T10: Switch on: upload starts the run; remove spec 003's direct path**
  - New migration replacing `finish_invoice_upload` so it calls `enqueue_approval_run`; remove `runExtractionAction` and
    the web app's agent client, `AGENT_SERVICE_*` leave the app's environment and the guardrails are updated; specs 002 and
    003 updated where their behaviour changed (same change); Playwright starts the bridge and a Temporal for the
    browser tests.
  - Done when: an end-to-end test uploads an invoice and, with no button press, it is read, routed and decided; the
    engine-down upload test passes; the old specs' tests are updated and pass; `docs/dev-setup.md` explains running
    Temporal, the bridge and the agent together.
- [ ] **T11: Hardening and sign-off**
  - Guardrails (service key only in the bridge, no Temporal client in the web app, no free-form SQL in the bridge, time
    scale guard, no logging), every acceptance criterion mapped to a named test below, CI job for the workflow
    definitions, documentation, status `implemented`, review.
  - Done when: the table of acceptance criteria to named tests is filled in here and all pass; CI is green on every job.
