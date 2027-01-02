# 004 Plan

Written for the draft spec. Items marked "(open question N)" follow the spec's open questions and may change. Anything
about Zigflow was a hypothesis until the T1 spike.

**After the spike (2026-12-30, ADR 0003 and 0007):** the workflow is written with the Temporal TypeScript SDK and its
worker runs inside the bridge. Wherever this plan says "HTTP activities" or `/activities/...`, read "a function in the
bridge that the worker calls": same names, same inputs (ids only), same idempotency keys, but no endpoint and no
activity secret. Nothing else in the plan changes.

## Approach
Keep the **decision and its record in Postgres**, and use the workflow engine only to **wait, time and sequence**.

```
 Browser ──► Next.js (as the user) ──► Postgres (RLS, functions)           ◄── Supabase Storage
                                          │  ▲                                   ▲
                       outbox rows        │  │ wf_* functions (allowlist)        │ one file download
                                          ▼  │                                   │
                                      Bridge (trusted, TypeScript) ──────────────┘
                                          │  ▲
                          start / signal  │  │ HTTP activities
                                          ▼  │
                                  Temporal ◄─ worker running workflows/*.yaml (Zigflow) or SDK fallback
                                                         │ HTTP
                                                         ▼
                                              Agent service (spec 003, unchanged)
```

1. **Outbox, not dual writes.** `finish_invoice_upload` (and the approver's decision, and "read again") write their
   own row **and** an outbox row in the same transaction. The bridge claims outbox rows (`for update skip locked`),
   starts or signals the workflow with a deterministic id, then marks the row delivered. A crash between the two
   repeats the delivery, and starting or signalling is idempotent. The app never needs to reach Temporal.
2. **The decision is the user's database call; the workflow reacts.** `decide_approval` runs as the signed-in user and
   enforces role, segregation of duties, "first decision wins" and "decide on what you saw". Only then is a
   `signal_decision` outbox row written. A workflow signal alone creates nothing.
3. **Rules live in SQL.** `wf_evaluate_rules(run)` reads the stored extraction and the run's settings copy itself and
   returns `auto_approve` or `needs_human` with fixed-word reasons. The workflow cannot pass it inputs, so a
   compromised worker cannot talk it into an approval, and pgTAP tests the boundaries (one minor unit over the limit,
   0.899 against 0.90).
4. **Side effects are idempotent steps** with keys (`invoice:<id>:run:<n>:<kind>`), each followed by an audit entry,
   and each with a defined undo (compensation).
5. **Zigflow is a replaceable layer.** Every workflow step is "call this bridge endpoint" (plus the agent for reading).
   The orchestration (wait for a signal, timers, branches, compensation) is the only thing Zigflow or the SDK
   expresses. If the spike finds a gap, that one workflow is written with the Temporal TypeScript SDK; endpoints,
   tables and tests stay the same.

Key trade-offs: an extra service (the bridge) in exchange for a web app that never holds privileged keys and never needs
network access to Temporal; SQL rules in exchange for testing in pgTAP rather than Vitest; a local single-process
Temporal for development and CI (`temporal server start-dev`) rather than the final self-hosted Postgres-backed one
(deployment is issue #26).

## The workflow (`approve-invoice`, one run per invoice run)
Input: `{ run_id, org_id, invoice_id }` (ids and numbers only, never text from an invoice).

1. `wf_start_run(run)`: mark running, `invoice.status = processing`, audit `run_started`.
2. `extract`: `wf_start_extraction` (workflow-actor variant of spec 003's `start_extraction`: same per-invoice and
   daily limits, no per-member limit) → bridge downloads the file and calls the agent (`POST /v1/extract-invoice`) →
   validates the answer with the same Zod schema → `wf_record_extraction` (`recorded_by = workflow`) or
   `wf_fail_extraction`. Retries on provider unavailable or quota: backoff, at most 3 attempts, then fall through to a
   person with `extraction_failed`.
3. `wf_evaluate_rules(run)` → `auto_approve | needs_human` + reasons; audit `rules_decided`.
4. `hold`: ledger `hold` if total and currency exist (idempotent).
5. **Auto path:** go to step 8 as approved by `rules.v1`.
6. **Human path:** `wf_create_task(run)` (invoice `awaiting_approval`, `due_at`), then race:
   - signal `decision` (carries the decision id; the bridge re-reads the decision from the database, never trusts the
     signal's payload);
   - timers: `due_soon` at `sla/2`, `overdue` + escalate at `sla` (`wf_escalate`), expire at `sla × 3`
     (`wf_expire`: `due_at + 2 × sla`);
   - signal `re_extract`: run step 2 again without touching timers.
7. Rejected / expired: `release` the hold, then finalize (`rejected`, or `needs_attention` with `expired`).
8. Approved: `post` ledger entry → `wf_finalize(approved)`. If `wf_finalize` fails permanently: `release`
   (compensation), `wf_finalize(needs_attention, finalize_failed)`, audit both. Compensation retries until it succeeds.
9. Any unexpected failure anywhere: `release` if a hold exists and `needs_attention` with `internal_error`; the run is
   never left `running` without a workflow behind it (a reconciler in the bridge looks for active runs whose workflow has
   stopped and ends them the same way, and starts one again that the engine does not know; T7).

Determinism: workflow code reads no clock or randomness of its own; durations come from the input. For tests the bridge
multiplies `sla_hours × 3600` by `WORKFLOW_TIME_SCALE`, which is accepted only when `NODE_ENV` is not production (a
guardrail), and the scaled `due_at` is what is stored, so the screen and the engine agree.

## Data
Migrations are forward-only (never edit an applied one). `alter type ... add value` cannot be used in the transaction
that adds it, so the statuses get their own migration (T2).

- `invoice_status` gains `processing`, `awaiting_approval`, `approved`, `rejected`, `needs_attention`. `delete_invoice`
  already refuses anything but `uploaded` (spec 002); a test pins that.
- `invoice_extractions.recorded_by text not null default 'member' check in ('member','workflow')`.
- `approval_settings` (`org_id` pk): `auto_approve_enabled`, `auto_approve_max_minor bigint`, `min_confidence
  numeric(3,2)` 0.50 to 1.00, `currency`, `sla_hours` 1 to 168. Absent row = defaults. RLS: select for members; write
  only through `update_approval_settings` (owner or admin).
- `approval_runs`: `id`, `org_id`, `invoice_id`, `n`, `status` (`pending_start`, `running`, `awaiting_human`,
  `completed`, `needs_attention`), copied settings, `workflow_id`, `started_at`, `finished_at`, `outcome`
  (`approved_auto`, `approved`, `rejected`, `expired`, `failed`), `reason`. Unique partial index on `(invoice_id)` where
  the run is not finished (rule 1).
- `approval_tasks`: `id`, `org_id`, `run_id`, `invoice_id`, `extraction_id` (what the approver is shown, updated by
  `re_extract`), `status` (`pending`, `approved`, `rejected`, `expired`), `created_at`, `due_at`, `escalated_at`,
  `expires_at`. "Due soon" and "overdue" are derived from the clock and these columns; the workflow stamps
  `escalated_at`.
- `approval_decisions`: `task_id` **unique** (rule 11), `decision`, `reason` (max 500, control characters stripped),
  `decided_by`, `self_approved`, `extraction_id`, `created_at`. The unique key makes "first decision wins" a database
  fact.
- `workflow_outbox`: `id`, `org_id`, `kind` (`start_run`, `signal_decision`, `re_extract`), `payload` (ids only),
  `dedupe_key` unique, `created_at`, `delivered_at`, `attempts`, `last_error_code`. RLS: select for owners and admins
  (a "is the engine keeping up" view); no client writes.
- `ledger_entries`: `id`, `org_id`, `invoice_id`, `run_id`, `kind` (`hold`, `post`, `release`), `amount_minor`
  (positive), `currency`, `idempotency_key` unique, `created_at`. Append-only. The balance for an invoice is
  `hold − release` before posting and `post` after; a "sum is zero" view for tests nets `hold`, `release` and `post`.
- `audit_log`: `id bigint identity`, `org_id`, `invoice_id`, `run_id`, `event` (check against a fixed list), `actor_type`
  (`user`, `workflow`, `rules`, `system`), `actor_id uuid null`, `detail jsonb` (fixed keys only, size-capped by a
  check), `created_at`. Select for members; **no** update or delete grant for any role, plus a trigger that refuses
  them even for the table owner's `authenticated` path. Timeline reads it.
- Decided while building T2:
  - Every row that belongs to a run points at `(run, invoice, organization)` with one composite foreign key, so a row can
    never mix two organizations, whoever writes it.
  - No role can write these tables, the service role included: the bridge will go through `wf_*` functions only.
  - `enqueue_approval_run` sets the invoice to `processing` at once, so it cannot be deleted while its run waits to start.
  - The append-only guard has one exception: deleting the whole organization takes its rows with it. `audit_log.actor_id`
    has no foreign key, because deleting an account would otherwise have to change a row.
  - An audit entry's `detail` accepts ids, fixed words and true/false only. A rejection reason lives in
    `approval_decisions`; `list_timeline` joins it as `note`.
  - A reading that a task or a decision refers to cannot be deleted, so a decision never disappears with it.
  - A repeat-reading request counts as lost 5 minutes after it was delivered without a new reading, so it can be made again.
  - `src/features/invoices/repo.ts` still labels every invoice `uploaded`; T9 must pass the real status on.
  - Reopening creates a second run with `reopened = true` (at most one per invoice, by index); the rules must send it to a
    person.
  - Everything that showed `uploaded` invoices (list, page, file, readings) shows every finished status. Deleting, and
    starting a reading as a member, still need exactly `uploaded`.
- Decided while building T3:
  - Every `wf_*` function that works on a run takes `(run, invoice)` and answers `not_found` if they do not belong together.
  - A claim from the outbox is a loan of one minute (`available_at`), because the call that claims ends before the delivery
    does. A failed delivery is reported through `wf_mark_delivered(id, error)` and tried again after 2, 4, 8... seconds, at
    most 5 minutes. A later cleanup of delivered rows must keep the current UTC day: the 100 starts are counted there.
  - What the rules decided is kept on the run (`rules_version`, `rules_decision`, `rules_reasons`, `rules_extraction_id`).
  - `wf_run_state` was added: the bridge has no read access to these tables, so this is how it reads a person's decision.
  - `wf_start_run` returns `sla_seconds` (the claim cannot know it: the settings are copied at the start). `wf_create_task`
    takes a shorter clock for tests, never a longer one.
  - The worker reports an ending, the database checks it: `approved` needs the rules' or a person's yes and a `post`;
    `rejected` and `expired` need a `release` first. `failed` is one call: in the same transaction it closes the open task and a
    running reading, and releases what stands in the ledger. It is refused after a rejection, which is final.
  - A `release` is refused while a person may still approve, because their approval could then never be posted.
  - `wf_escalate`, `wf_expire` and `due_soon` refuse with `not_due` before their time (retry), and return the task's status,
    so a decision that came first is noticed.
  - `wf_start_extraction` takes a step name (`first:1`, or the outbox id of a repeat request and a number) and returns the same
    reading, with its status, when the same step is repeated. A retry after a provider failure needs a new name.
    `run_in_progress` is worth waiting for (at most 5 minutes): the reading in progress may be a member's. When it refuses with a limit, the bridge
    writes `wf_note(extraction_failed, <code>)` and goes on to the rules, which then see no usable reading.
  - The 100 starts a day count every start delivered today or still being tried, so an outage does not add up.
  - Work for a finished run is closed as `run_finished` instead of being tried for ever.
  - The service role can no longer write `invoices` or `invoice_extractions` directly, only through functions.
- Decided while building T5:
  - A step is tried without an end while its failure can pass (an outage makes a run wait, it does not break it). Whether it can
    pass is the step's own answer (`StepError.retryable`). The two waits that must end are in the workflow: 3 attempts after a
    provider failure (10 s and 60 s apart), and 5 minutes for somebody else's reading.
  - A workflow id is used once. If the engine has forgotten a finished workflow and it is started again, `wf_start_run` says that
    the run is over and nothing happens. Started again in the middle of a run, it does not read the invoice again once the rules
    have decided, and looks for a person's answer before it waits.
  - A signal is only a reason to look: its payload is not used, and `wf_run_state` says whether there is a decision.
  - Errors reach the engine's history as one fixed word, without text or stack.
- Decided while building T6:
  - The three deadlines are moments taken once from the task's row, not waits after each other. A repeated reading, an outage or
    a workflow started again does not move them. When they pass during an outage, they are carried out in order afterwards.
  - At the last deadline the database decides: an answer recorded before it counts, even if its signal has not arrived.
  - A repeated reading runs beside the wait, one at a time, and holds up neither a deadline nor an answer. Its step name is the
    request's id, so a request delivered twice is read once. If it fails, nothing changes for the person.
  - The hold is not changed by a repeated reading. The `post` takes its place with the amount the person approved.
  - `WORKFLOW_TIME_SCALE` shortens the organization's time when the task is made, so the row and the engine agree.
- Decided while building T7:
  - Undoing is one step, `cleanUp`, used by the workflow and by the reconciler. It looks at the run first: one that has ended is
    left alone, a rejection is carried out, anything else ends as `failed`. It is tried until it works, at most 10 minutes apart,
    also after an answer that says "never": otherwise the run would stay open. The one exception is a run that was deleted.
  - Only a refusal by the database about this run undoes it. A fault of the bridge itself (a wrong key, a missing migration, an answer
    of the wrong shape) is waited out like an outage, or a few minutes of it would overturn approvals people have made.
  - `finalize_failed` stands for an approval that could not be posted or finished; every other step gives `internal_error`.
  - `wf_active_runs` lists the runs whose start was delivered and that have not ended, in pages. The reconciler looks every 5
    minutes (`BRIDGE_RECONCILE_MS`).
  - A workflow the engine does not know is started again, not ended (the first plan was to end it): losing the engine's data,
    or an address of another engine, must not fail every open invoice. A workflow that has stopped has used up its id, so its run is ended.
  - A workflow cancelled or terminated by hand ends its run as `failed`, in the reconciler's next round.
  - A mistake in the workflow's own code does not end a run: the engine keeps trying, and a corrected version carries on.
- Decided while building T8:
  - The task page shows and sends the reading named by the task, not the newest one: that is what the database compares.
  - Approve is not offered when it would be refused (own upload, no total or currency, negative total); the page says why.
    The database still decides.
  - After any refusal except a missing or too long reason the page is loaded again, so a changed invoice shows its new values.
  - A `member` who opens the queue or a task is told that only approvers, admins and owners decide. Everyone may read the
    settings; only owners and admins get the form.
  - Amounts are typed without thousands separators, because "1,500" means different things in different countries.
  - Integration and browser tests bring an invoice to a person through the worker's own database functions
    (`waitForPerson` in `src/test/database.ts`), so they need no Temporal.
- Decided while building T9:
  - What an invoice's status is called depends on its run too: `processing` is "Waiting to start" until a worker picks the run
    up, and `awaiting_approval` is shown as "Being processed" once somebody has decided and the workflow is finishing.
  - "Overdue" is shown to owners and admins only; everybody else reads "Waiting for approval". Approvers see it in their queue.
  - The timeline shows its words through fixed lookups, also when a stored word is unknown. Invoices without a run have none.
  - Until T10 an invoice that is still `uploaded` keeps spec 003's button. While a person is waited for, the button asks the
    workflow instead (same limits per minute as a reading). In every other status there is no button.
- Decided while building T10:
  - The run is queued inside `finish_invoice_upload`, in the same transaction: an invoice without a run cannot come about any
    more, and an upload that is refused starts nothing.
  - Invoices uploaded before the switch are left alone. A migration that starts approvals for old invoices would use up the
    day's readings and could not be undone. Their page says that an owner or admin can delete them and upload them again.
  - `runExtraction` and the web app's agent client are deleted, not shared: the bridge has its own steps. The tests of the
    agent's answer moved to `services/bridge/test/answer.test.ts`. The database functions for a reading by a member stay, for
    old invoices only: they refuse every invoice that has a run.
  - The browser tests run in two parts. In the first nothing carries work to the engine, so tests can put an invoice where they
    need it. `workflow.spec.ts` comes last, starts Temporal and the bridge itself, and runs the whole path. Until it does,
    the engine is down, which is the engine-down test.
- All tables have `org_id` and RLS with a policy test (rule of the repo); `11-tenant-table-rules.test.sql` must keep
  passing.

Functions (all `security definer`, `set search_path = ''`, error codes as message text, as in specs 002 and 003):
- User-facing, `authenticated` only: `update_approval_settings`, `get_approval_settings`, `decide_approval(task,
  decision, reason, extraction_id)`, `request_reextraction(invoice)`, `reopen_invoice(invoice)`,
  `list_approval_tasks(org, page)`, `list_timeline(invoice)`. The internal `enqueue_approval_run(invoice)` inserts the run,
  the outbox row and the audit entry in one transaction. It is **not** called by the upload until the last behaviour
  task (T10): that task replaces `finish_invoice_upload` (new migration) so it calls it, which is the switch that turns
  the automatic flow on.
- Bridge-only `wf_*` (`revoke ... from public, authenticated, anon`; the service role keeps access): `wf_claim_outbox`,
  `wf_mark_delivered`, `wf_start_run`, `wf_run_state`, `wf_start_extraction`, `wf_record_extraction`, `wf_fail_extraction`,
  `wf_evaluate_rules`, `wf_create_task`, `wf_escalate`, `wf_expire`, `wf_ledger`, `wf_finalize`, `wf_note` (audit, fixed
  events only), `wf_active_runs`. The database cannot narrow the service role, so the allowlist is enforced in the bridge's code and by
  guardrail tests (ADR 0007).

Error codes (user-facing): `not_authenticated`, `not_found`, `forbidden`, `already_decided`, `stale_extraction`,
`own_invoice`, `reason_required`, `reason_too_long`, `invalid_decision`, `missing_total`, `negative_total`,
`invalid_settings`, `invalid_page`, `not_waiting`, `not_reopenable`, and for another reading spec 003's `run_in_progress`,
`invoice_run_limit` and `daily_limit`. `already_decided` carries the task's status in the error detail.

- Decided with the day's limit and corrections (`20270102090000_monthly_limit_cap_corrections.sql`):
  - `auto_approve_daily_max_minor` is on `approval_settings` and copied onto `approval_runs`. `wf_evaluate_rules` takes an
    advisory lock per organization, held to the end of its transaction, before it adds up the day. It is taken after the run's
    lock and only for an invoice that would otherwise pass, so nothing waits in a circle. The version stays `rules.v1`, as when
    `possible_duplicate` was added; the reasons and the run's copied settings say what was applied.
  - `update_approval_settings` takes the new amount as an optional last argument: without it the stored amount stays, so a page
    from before the release can still save.
  - A correction is a row in `invoice_extractions` (`recorded_by = 'person'`, `corrected_from`), written only by
    `correct_invoice_values(task, extraction, ...)`. The alternative, a table of its own, would have needed a second id in the
    task, the decision, the stale check, the ledger and the duplicate check. The price is that whatever counts or chooses readings
    must leave corrections out or put them first: `counted_readings`, `readings_today`, `is_correction` and `newest_result` are
    the only places that know how. A check on the table keeps confidence and model out of a person's row.
  - Codes: `not_authenticated`, `not_found`, `forbidden`, `already_decided`, `stale_extraction`, `own_invoice`,
    `invalid_values`, `nothing_changed`, `correction_limit`; `request_reextraction` gains `values_corrected`.
  - The workflow did not change: a request to read again that is delivered after a correction ends as `not_active`.
  - Tests: pgTAP `27-monthly-limit-daily-cap-corrections.test.sql`, `approvals.int.test.ts` (two invoices judged at once),
    `e2e/approvals.spec.ts` (a correction with the keyboard).

## Contracts
- Zod in `src/features/approvals/schema.ts`: decision input (`decision`, `reason`, `extraction_id`), settings input
  (ranges of rule 4), timeline and task rows (read from generated types, narrowed by Zod).
- Bridge HTTP (internal, shared-secret bearer like the agent, body-size capped, never logs bodies):
  `POST /activities/{start-run, extract, evaluate, hold, create-task, escalate, expire, post, release, finalize, note}`
  each taking ids only and returning a small fixed-shape answer with an error code on failure. Idempotent by the
  step's key.
- Workflow input and signals: see above; signal payloads hold ids only.
- Environment (server-only, validated in `src/lib/env.ts` for the app, in its own `config` for the bridge): the app gains
  nothing (no Temporal address, no bridge address). The bridge gets the Supabase URL and service-role key, the
  Temporal address and namespace, the agent URL and token (shared with spec 003's agent), and its own activity secret.

## Components touched
- `supabase/migrations/` (statuses; tables; functions; `finish_invoice_upload`), pgTAP files 16 to 18, regenerated types.
- `src/features/approvals/`: `schema`, `types`, `service` (pure), `repo`, `queries`, `actions`, `messages`, `format`.
- `src/app/[orgSlug]/approvals/` (queue, task page) and `settings/approvals/`; the invoice page gains status, timeline
  and the repeat-reading request; the spec 003 extraction panel keeps its look but calls `request_reextraction`.
- `src/features/extractions/`: `runExtractionAction` is removed in T10 (the service function stays for the bridge's
  logic only if it is shared; otherwise deleted); the agent client moves into the bridge, since only the bridge may
  know the agent's URL and secret now. The app's guardrail ("agent URL only in `agent-client.ts`") is updated in the
  same change, and `AGENT_SERVICE_*` leave the app's environment.
- `services/bridge/` (new, TypeScript): `config`, `db` (allowlist wrapper), `relay` (outbox → Temporal), `activities`
  (HTTP), `reconcile`, tests, README, a CI job.
- `workflows/approve-invoice.yaml` (Zigflow) or `services/bridge/src/workflows/` (SDK fallback); a README of what is
  proved.
- CI: a job that installs the Temporal CLI, starts `temporal server start-dev`, and runs the engine tests; the
  workflow schema check runs in the docs/lint job.
- Docs: ADR 0003 (spike result), ADR 0007, `architecture.md`, `dev-setup.md`, `progress.md`.

## Testing
- **pgTAP** (new files): isolation between organizations for every table; no direct writes; every function and error
  code; `decide_approval` (role, own invoice, owner exception, second decision, stale extraction, removed member);
  `rules.v1` boundaries and every reason; ledger idempotency and sum-to-zero; audit log refuses update and delete for
  every role; outbox dedupe; delete refused in every non-`uploaded` status. Mutation checks as in earlier specs.
- **Unit (Vitest):** settings and decision schemas, messages, formatters, the approvals service with fakes (call order,
  every failure mapped).
- **Bridge tests (Vitest in `services/bridge`):** the allowlist wrapper rejects any other function name; relay
  claims and marks correctly; activities are idempotent; the service key appears in one file.
- **Engine tests (CI Temporal):** short timers via `WORKFLOW_TIME_SCALE`: auto approval, human approval, rejection,
  overdue and escalation, expiry, repeat reading mid-wait, worker restart mid-timer (kill and restart the worker),
  engine down during upload, forced finalize failure and compensation, duplicate signal and duplicate start.
- **Integration (real Supabase + bridge + Temporal + agent with the fake provider):** upload → run → decision → ledger.
- **Browser (Playwright):** queue, task page, approve, reject with reason, the `member` view, HTML-as-text, keyboard.
- Acceptance criteria map: 1 T1; 2, 3 T10; 4, 5 pgTAP (T3) and engine tests (T5); 6, 7, 8, 13 pgTAP (T2) and
  integration (T8); 9 engine tests (T6); 10 engine tests (T7); 11 pgTAP (T3) and engine tests (T7); 12 pgTAP (T2) and
  browser (T9); 14 browser (T8); 15 pgTAP and service tests (T3); 16 T5 (job) and T11.

## Risks and rollback
- **Zigflow cannot express a needed construct.** Mitigation: the T1 spike runs before any other task; per-workflow SDK
  fallback; steps are plain HTTP either way.
- **Temporal in CI is slow or flaky.** Mitigation: `start-dev` (single process), short scaled timers, no sleeps in tests
  (wait on state), the job is separate so a failure points at the engine.
- **The bridge holds a powerful key.** Mitigation: one process, allowlist wrapper, guardrails (key name only in
  `services/bridge/`, no free-form SQL), no inbound traffic from the internet (internal network only), secrets via
  environment, documented in ADR 0007.
- **`finish_invoice_upload` changes behaviour of accepted specs.** Mitigation: it changes only in T10, after the whole
  flow works end to end, in a new migration; spec 002's and 003's tests that expect `uploaded` or the direct button
  are updated in the same task and listed in `tasks.md`; invoices then show `processing` after upload.
- **The outbox grows if the bridge is off.** Mitigation: it is visible to owners and admins; it holds ids only; a daily
  cleanup of delivered rows is in the operations spec.
- **Rollback:** migrations are forward-only. Turning the relay off stops all new runs and leaves invoices in
  `processing` with the outbox intact; restarting resumes. T10 (the switch: upload starts the run, spec 003's direct
  button path is removed) is the only behaviour change to existing screens, so every earlier task leaves `main` usable
  with the spec 003 button still working. If T10 must be backed out, a forward migration restores the old
  `finish_invoice_upload`.

## Email reminders (rule 25, added 2027-01-02)
Migration `20270102120000_reminders.sql`. `reminder_emails` holds one row per email; its id is also the provider's idempotency key. `reminder_tasks`
has the primary key (task, person, kind), which is what makes a reminder happen once. Both have `org_id` and RLS: a person reads their own rows,
nobody writes. `wf_claim_reminders(batch, daily_cap)` decides who gets what and lends each email out for five minutes;
`wf_mark_reminder(email, result)` closes it. The bridge calls them from `src/reminders.ts` once a minute, beside the relay. The workflow is unchanged, so waiting
approvals can be replayed.

**Provider: Brevo**, called with plain `fetch` in `src/mail.ts`, the only file that knows it. 300 emails a day are free without a card
([email API](https://www.brevo.com/features/email-api/)), one address can be [verified with a code](https://developers.brevo.com/docs/getting-started-with-senders-and-domains)
without owning a domain, and a repeated `idempotencyKey` is [refused for 30 minutes](https://developers.brevo.com/docs/heterogenous-versions-batch-emails).
Looked at too: SMTP2GO (1,000 a month free, but [no Gmail senders](https://www.smtp2go.com/blog/sender-domain-vs-single-sender-emails/)) and Resend (needs a domain). Read on 2027-01-02.
- From a free address such as Gmail, Brevo replaces the sender with an address of its own, and the email is more likely to land in spam. Use your own domain before real customers.
- Brevo may ask you to have sending switched on by its support.
- The default limit of 200 leaves room for sign-in emails on the same account.
