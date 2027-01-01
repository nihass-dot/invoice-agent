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
- [x] **T7: Workflow, part 3: compensation and resilience**
  - Compensation on a permanent finalize failure, the reconciler for `running` runs with no workflow, restart handling.
  - Done when: engine tests kill and restart the worker mid-timer and mid-wait and the deadlines fire once at the original
    times; stop the engine during enqueue and the run starts after it is back; a forced finalize failure leaves a
    `release`, `needs_attention` and a zero sum; the reconciler ends an orphan; a hostile invoice sample never changes any
    rule input. Mutation-check: compensation skipped, compensation not idempotent, a timer restarted after a restart.
- [x] **T8: Web: settings, approver queue, task page, decisions**
  - `src/features/approvals/`, `settings/approvals`, `approvals` and the task page; actions with Zod and role checks (and
    RLS behind them); every message in plain words; keyboard and screen-reader behaviour like spec 003's panel.
  - Done when: unit tests for schema, service, messages; integration tests for each role, the uploader rule, a second
    decision, a stale reading, a removed member, another organization; browser tests for approve, reject with a reason,
    the `member` view, HTML in a name as text, keyboard use. Review for the cache-components rules (request data inside
    `<Suspense>`), a build with and without `.env.local`.
- [x] **T9: Web: timeline and statuses on the invoice pages**
  - The timeline panel (from `list_timeline`), statuses in the invoice list and page, the escalation highlight for owners
    and admins, "waiting to start" for an undelivered run, the repeat-reading request (calls `request_reextraction`; the
    spec 003 button path still exists until T10).
  - Done when: browser and unit tests cover each timeline event, the actor labels (`self_approved`, automatic), no invoice
    text in entries, deletion unavailable past `uploaded`.
- [x] **T10: Switch on: upload starts the run; remove spec 003's direct path**
  - New migration replacing `finish_invoice_upload` so it calls `enqueue_approval_run`; remove `runExtractionAction` and
    the web app's agent client, `AGENT_SERVICE_*` leave the app's environment and the guardrails are updated; specs 002 and
    003 updated where their behaviour changed (same change); Playwright starts the bridge and a Temporal for the
    browser tests.
  - Done when: an end-to-end test uploads an invoice and, with no button press, it is read, routed and decided; the
    engine-down upload test passes; the old specs' tests are updated and pass; `docs/dev-setup.md` explains running
    Temporal, the bridge and the agent together.
- [x] **T11: Hardening and sign-off**
  - Guardrails (service key only in the bridge, no Temporal client in the web app, no free-form SQL in the bridge, time
    scale guard, no logging), every acceptance criterion mapped to a named test below, CI job for the workflow
    definitions, documentation, status `implemented`, review.
  - Done when: the table of acceptance criteria to named tests is filled in here and all pass; CI is green on every job.
  - Acceptance criteria, each with its named tests (paths from the repo root). `src/test/guardrails.test.ts` fails when a named
    test does not exist:

| # | Acceptance criterion | Named tests |
|---|---|---|
| 1 | The spike report says what Zigflow proved | ADR 0003 (the table "Capability"); `src/test/guardrails.test.ts` "keeps the workflow to order and waiting: its steps' and its own files, and the engine's sandbox" (the SDK is what is used) |
| 2 | One run per upload, read without a button | `supabase/tests/database/12-invoices.test.sql` "finishing starts exactly one approval run, which waits for the engine"; `src/features/invoices/invoices.int.test.ts` "starts one approval, which waits while nothing carries it to the workflow engine (spec 004 rule 1)"; `e2e/workflow.spec.ts` "an upload while the engine is down waits, then is read, routed and decided by itself" |
| 3 | An upload while the engine is stopped starts later, once | `e2e/workflow.spec.ts` "an upload while the engine is down waits, then is read, routed and decided by itself"; `services/bridge/test/resilience.int.test.ts` "the engine and the bridge stop: a run queued meanwhile starts once, and the deadlines of a waiting one stay"; `services/bridge/test/relay.test.ts` "delivers again after a crash between delivery and mark, and nothing starts twice" |
| 4 | Automatic approval off: always a person | `supabase/tests/database/22-approval-rules.test.sql` "switched off: a person, whatever the invoice", "without settings nothing is approved automatically"; `services/bridge/test/workflow.int.test.ts` "auto_disabled" |
| 5 | Automatic approval at its limits, and each reason | `supabase/tests/database/22-approval-rules.test.sql` "exactly at the limit: approved", "one cent over: a person", "overall 0.899 against 0.90: a person", "another currency: a person, even for one cent", "no total: a person", "a reading with problems: a person"; `services/bridge/test/workflow.int.test.ts` "happens when every rule holds, and never starts a second time", "does not happen, and a person is asked: %s (%j %s)"; `e2e/workflow.spec.ts` "a small, clear invoice is approved with nobody involved, and says so" |
| 6 | Who can decide | `supabase/tests/database/20-decide-approval.test.sql` "a member cannot approve", "an approver can approve", "the same as for an unknown id"; `src/features/approvals/approvals.int.test.ts` "lets an approver, an admin and an owner approve", "refuses a member, here and in the database when the role check is bypassed", "shows another organization nothing", "answers an unknown task like another organization's"; `e2e/approvals.spec.ts` "a member cannot decide, an uploader can only reject, and an outsider sees nothing" |
| 7 | Your own upload | `supabase/tests/database/20-decide-approval.test.sql` "an approver cannot approve their own upload", "nor can an admin", "an owner can approve their own upload", "on the timeline too"; `src/features/approvals/approvals.int.test.ts` "lets nobody but an owner approve their own upload; everyone may reject it" |
| 8 | Two decisions at once | `src/features/approvals/approvals.int.test.ts` "keeps the first of two decisions, also when both arrive at once"; `supabase/tests/database/20-decide-approval.test.sql` "a second decision is refused and says what was decided" |
| 9 | Overdue, then expired, never approved | `services/bridge/test/workflow.int.test.ts` "nobody answers: due soon, overdue, expired, and never approved"; `services/bridge/test/waiting.int.test.ts` "reminds, escalates and expires once each, at the times on the task, and never approves"; `e2e/approvals.spec.ts` "an overdue invoice is highlighted for the owner only, and a member asks for another reading" |
| 10 | Deadlines survive a restart | `services/bridge/test/resilience.int.test.ts` "the engine and the bridge stop: a run queued meanwhile starts once, and the deadlines of a waiting one stay"; `services/bridge/test/waiting.int.test.ts` "keeps the deadlines of a task that was there before, and carries out what is late at once and in order" |
| 11 | The ledger, and undoing it | `supabase/tests/database/23-workflow-functions.test.sql` "once: again gives the same entry", "releasing brings it back to zero, once", "rejected, with nothing left in the books"; `services/bridge/test/resilience.int.test.ts` "an approval that cannot be finished: the posted amount is given back, and a person has to look"; `services/bridge/test/workflow.int.test.ts` "rejected: gives the hold back and ends the run, however often it is told", "approved: posts the amount", "nobody answers: due soon, overdue, expired, and never approved" |
| 12 | The timeline, which nobody can change | `supabase/tests/database/19-approval-tables.test.sql` "the audit log and the ledger refuse update, delete and truncate for every role, the table owner included"; `supabase/tests/database/21-approval-requests.test.sql` "no text from an invoice or a person is in the log itself"; `src/features/approvals/approvals.int.test.ts` "record every step with who did it, for members only"; `e2e/approvals.spec.ts` "the timeline names who decided, and shows no text from the invoice" |
| 13 | A decision on an older reading | `supabase/tests/database/20-decide-approval.test.sql` "approving an older reading is refused"; `src/features/approvals/approvals.int.test.ts` "refuses a decision on a reading that was replaced, then takes one on the new reading"; `e2e/approvals.spec.ts` "a reading that changed meanwhile is shown, and has to be decided on again" |
| 14 | The approver's screen | `e2e/approvals.spec.ts` "an approver opens the queue and approves, with the keyboard", "rejecting needs a reason, which stays as plain text"; `e2e/workflow.spec.ts` "a hostile vendor name is shown as text and never runs" |
| 15 | A member's reading never approves by itself | `supabase/tests/database/22-approval-rules.test.sql` "a perfect reading recorded by a member is never enough"; `services/bridge/test/workflow.int.test.ts` "member_recorded" |
| 16 | CI checks the workflow and runs it on a real engine | `services/bridge/test/engine.test.ts` "the workflow uses nothing its sandbox forbids"; `services/bridge/test/workflow.int.test.ts` "every workflow of this file can be replayed: the same history leads the code to the same steps"; `.github/workflows/ci.yml` (job "Approval workflow (Temporal)", with a throwaway engine) |
| 17 | A limit for what is approved automatically in a day | `supabase/tests/database/27-monthly-limit-daily-cap-corrections.test.sql` "exactly what is left: approved, and what a person decides used up nothing", "what was approved yesterday (UTC) does not count"; `src/features/approvals/approvals.int.test.ts` "is not passed by two invoices that are judged at the same moment" |
| 18 | A person corrects the values | `supabase/tests/database/27-monthly-limit-daily-cap-corrections.test.sql` "what was read is still there", "with the corrected amount", "but not their own upload"; `src/features/approvals/approvals.int.test.ts` "is refused to members, strangers and uploaders who are not the owner"; `e2e/approvals.spec.ts` "an owner corrects a misread total with the keyboard, and what was read stays visible" |
| 19 | A correction stands | `supabase/tests/database/27-monthly-limit-daily-cap-corrections.test.sql` "a corrected invoice is not read again", "but the correction stands" |
| 20 | Email reminders: once, to the right people, without invoice data | `supabase/tests/database/28-reminders.test.sql` "nor again later: once per task", "under the same ids, which the provider sends once", "somebody removed meanwhile gets none, and what was decided meanwhile is not counted", "an approver is not reminded of their own upload", "refused three times in a day: left alone"; `services/bridge/test/reminders.int.test.ts` "reminds the approver once, and not the approver who uploaded it"; `services/bridge/test/mail.test.ts` "cannot tell when it is away or too slow"; `services/bridge/test/reminders.test.ts` "says when it stops and starts working, once each, without an address or the provider's words"; `src/test/guardrails.test.ts` "knows the mail provider only in mail.ts, and gives an email nothing that was read from an invoice" |
