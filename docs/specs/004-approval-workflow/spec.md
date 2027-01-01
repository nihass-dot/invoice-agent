# 004 Approval workflow (rules, people, timers, undo)

- Status: implemented
- Owner: nihass-dot
- Related ADRs: 0001 (RLS), 0003 (Temporal; this workflow uses its TypeScript SDK, as the T1 spike showed), 0005 (agent service boundary), 0007 (workflow bridge and trusted recorder)
- Depends on: spec 002 (invoices), spec 003 (extraction; its interim button is replaced here)

## Goal
When an invoice is uploaded, Approval Desk reads it, decides by rule whether a person must look at it, waits for that
person with a clock running, and records who decided what and why. If a later step fails, earlier side effects are
undone. This is the first durable, long-running process in the product (constitution 4): an approval can wait days, so
its progress must survive a restart of any server.

Two rules from earlier specs shape everything here. **Agents propose; rules and people decide** (constitution 5): a
model's answer is never a decision. And **a result recorded by a member is not trustworthy** (spec 003, "Known and
accepted"): an automatic decision may only use a result recorded by a trusted worker, never one a member could have
written. No real money moves: payment is a simulated ledger (product brief).

## User stories
- As a member, I upload an invoice and it is read and routed without pressing anything.
- As an approver, I see a queue of invoices waiting for me, oldest due first, with the file next to what was read, and I
  approve or reject with a reason.
- As an owner or admin, I set the rules once (can small, clear invoices be approved automatically, up to what amount,
  at what confidence) and I can see why each invoice went the way it did.
- As somebody who may decide, I am told in the product, and by email if the operator has set that up (rule 25), when an
  invoice has waited too long, and nothing is ever approved just because nobody answered.
- As anyone in the organization, I can open an invoice and see its timeline: every step, who or what did it, and when.
- As the business, I can trust that a rejected or failed invoice leaves nothing behind in the (simulated) books.

## Rules and behavior
### Starting
1. **Automatic start.** When an upload finishes (`uploaded`), the app records one approval run for that invoice. The
   run is started by a durable relay, not by the upload request itself (plan: outbox), so an upload never fails or
   hangs because the workflow engine is down; the run simply starts when the engine is back. One invoice has at most
   one active approval run; starting twice is harmless (idempotent by invoice).
2. **Extraction becomes a workflow step.** The run's first step is the extraction of spec 003, called through the same
   agent service and contract (ADR 0005), with the same limits and failure codes. The invoice page's "Read this
   invoice" button no longer starts a run by itself; it asks the workflow to repeat the step (rule 14). The interim
   45-second request of spec 003 rule 12 is removed.
3. **The trusted recorder.** The extraction result used for a decision is recorded by the workflow's trusted worker
   (ADR 0007), marked `recorded_by = workflow`. A result recorded by a member (spec 003) is shown but is never an
   input to an automatic decision. A person approving does so looking at the original file, so a member-recorded
   result is acceptable input to a human, never to a rule.

### Rules (auto or human)
4. **Organization settings.** Each organization has approval settings, edited by owners and admins only:
   `auto_approve_enabled` (default **off**), `auto_approve_max` (an amount in the organization's `currency`, default
   0, so nothing qualifies until set), `auto_approve_daily_max` (the most that is approved automatically in one UTC day, in the
   same currency, default 0, so nothing qualifies until set), `min_confidence` (default 0.90, between 0.50 and 1.00), `currency` (ISO 4217,
   default `USD`), `sla_hours` (default 48, between 1 and 168). A change takes effect for runs that start after it; a
   run already waiting keeps the settings it started with (they are copied onto the run).
   An organization from before the day's limit existed got one equal to its `auto_approve_max`: every invoice that qualified
   still does, one or more a day up to that amount, until an owner or admin chooses more.
5. **The decision.** After extraction, a fixed, versioned rule set (`rules.v1`) returns `auto_approve` or
   `needs_human`, plus the list of reasons. It returns `auto_approve` only if **all** hold: auto-approve is enabled; the
   extraction run is `succeeded` (not `needs_review`, not failed); it was recorded by the workflow; total, currency and
   vendor are all present; the currency equals the organization's; the total is not above `auto_approve_max`; what the
   rules approved today (UTC) in that currency plus this total is not above `auto_approve_daily_max`; the
   overall confidence and the confidence of the total and of the currency are each at least `min_confidence`; no
   problems. Anything else is `needs_human`, and the reasons are fixed words (`auto_disabled`, `extraction_failed`,
   `member_recorded`, `needs_review`, `missing_vendor`, `missing_total`, `negative_total`, `zero_total`, `missing_currency`,
   `other_currency`, `above_limit`, `above_daily_limit`, `possible_duplicate`, `low_confidence`, `reopened`), never text from the invoice.
   `possible_duplicate`: another invoice of the organization that was not rejected has the same vendor, invoice number (capitals
   and outer spaces ignored), total and currency, either in the values that stand (a person's correction, rule 24) or in its newest
   successful reading. So a second scan is caught whether it is read correctly or with the mistake that was corrected on the first. The rules look at the newest
   reading, whatever became of it, and decide once per run.
   `above_daily_limit` is checked last, and only when nothing else sends the invoice to a person. Invoices of one organization
   are judged one after the other at that point, so two at once cannot both use what is left. An automatic approval counts
   for its day even if a later step fails, and what people approve never counts.
6. **Failure to extract is not a rejection.** If extraction fails after its allowed attempts (spec 003 limits and
   codes), the invoice goes to a person with reason `extraction_failed`. A person can approve or reject it by reading
   the file, except that approving needs a total and a currency (rule 9).
7. **Every decision is recorded** with its inputs (the extraction run id, the settings copy, the rule version), its
   output, its reasons, and who or what decided (`rules.v1`, or the user). Automatic approvals are labelled as such
   everywhere they are shown.

### People
8. **Who may decide.** Members with the role `approver`, `admin` or `owner` may approve or reject. A `member` may not,
   in the action and in the database. An approver sees only their own organization's tasks.
9. **What a decision needs.** Approve needs a total and a currency from the extraction the approver was shown (or the
   corrected values of rule 24). Reject needs a reason of 1 to
   500 characters, shown as plain text; an approval may carry one too. A total of zero can be approved by a person; a
   negative total (a credit note) can only be rejected, because the simulated ledger reserves and posts amounts to pay.
   A decision is made against the extraction run the approver saw; if a newer run
   was recorded since, the decision is refused with "this invoice changed, look again", so nobody approves numbers
   they did not see.
10. **Segregation of duties.** The person who uploaded an invoice cannot approve it. Exception: an `owner` may approve
    their own upload, and the timeline then says `self_approved`. (A one-person business must still be able to work.)
11. **One decision, once.** The first decision wins. A second one gets "already decided" and changes nothing. Two
    approvers pressing at once produce exactly one decision.
12. **The decision is the user's own database call.** The approver's action records the decision through a function that
    checks membership, role and the rules above as the signed-in user (like specs 002 and 003). The workflow then reacts
    to the recorded decision. A workflow signal alone can never create a decision.

### Time
13. **The SLA clock.** A human task has `due_at = created + sla_hours`. At half that time the task is marked `due_soon`;
    at `due_at` it is `overdue` and **escalated**: it moves to the top of every approver's queue, is highlighted for
    owners and admins in the invoice list and on the invoice page, and the timeline records it. Emails are
    a separate matter (rule 25). If nobody decides within `2 x sla_hours` after `due_at`,
    the task is marked `expired` (until it is, a person's decision still counts, even a late one) and the invoice becomes `needs_attention` (never approved, never silently rejected). An owner or
    admin can then reopen it once for a new human task (open question 4). An **owner** can also reopen a **rejected**
    invoice, once, and has to give a reason (1 to 500 characters), which the timeline shows. Either way an invoice is
    reopened at most once, and the new run goes to a person whatever the rules say.
14. **Repeating extraction.** While an invoice awaits a human, any member may ask for another reading (still limited by
    spec 003's 3 counted runs), unless a person has corrected the values (rule 24). The new result does not restart the SLA clock. An approver who had the old reading open
    gets rule 9's "this invoice changed".
15. **Timers survive restarts.** A task's deadlines are held by the workflow engine, and also stored on the task row so
    the page can show them. Restarting the worker or the engine does not lose, shorten or double a timer.

25. **Email reminders.** When a task becomes `due_soon` or `overdue`, the people who may approve it get an email: the organization's
    name, how many invoices wait for them, how many of those are overdue, and a link to the queue. Never a vendor, an amount, a file name or any text from an invoice.
    - **Off unless configured.** The bridge sends them only with `BRIDGE_MAIL_API_KEY`, `BRIDGE_MAIL_FROM` and `BRIDGE_APP_URL` set.
    - **Who.** An approver, admin or owner with a confirmed address, checked again at the moment of sending. Nobody is reminded of an upload they
      cannot approve themselves (rule 10).
    - **Once** per task, person and kind. Tasks that come due together share one email, and a person gets at most one an hour per
      organization. After a crash the email is tried again under the same id, which the provider refuses to send twice.
      If 25 minutes pass without a clear answer it is given up: perhaps not sent, but never sent twice.
    - **Limit.** At most `BRIDGE_MAIL_DAILY_CAP` (default 200) emails per UTC day, and a quarter of that for one organization. What does not
      fit is sent the next day if it still waits. A person whose emails the provider refused three times in 24 hours gets no new one until
      the first refusal is a day old.
    - **When it does not work,** the bridge says so once, and once more when it works again: fixed words and numbers, no address.
    - **Switched on later,** it reminds of everything that is due soon or overdue at that moment, grouped and limited as above.
    - **Apart from the workflow.** The reminders read the database in a loop of their own. Mail that is down holds up no approval.
    - **Kept:** who was reminded of which task and when, for 60 days. Never the address or the text.

### Undo (compensation)
16. **A simulated ledger.** Money is never moved. The workflow writes entries to `ledger_entries`: a `hold` when an
    invoice goes to a person or is auto-approved (reserving its total; no entry if the total is missing or negative), a `post` when it is approved, a `release` when
    it is rejected, expires or fails. A `post` takes the place of the hold (its amount is what was approved, which another reading may have changed), and a
    `release` gives back whichever of the two stands, so an invoice's sum is (post, or else hold) minus release.
    Entries are append-only, and each carries an idempotency key
    (`invoice:<id>:run:<n>:<kind>`), so a retried step never writes twice.
17. **Later failure undoes earlier steps.** Order of side effects after approval: `post` the ledger entry, then mark the
    invoice `approved`. If marking fails after the ledger post, the workflow writes a `release` (compensation), sets
    the invoice `needs_attention` with reason `finalize_failed`, and records both on the timeline. A rejection or
    expiry writes `release` for the hold. Compensation is itself idempotent and retried until it succeeds.
18. **Statuses.** Invoice status gains: `processing` (workflow running before a human is needed), `awaiting_approval`,
    `approved`, `rejected`, `needs_attention`. An invoice in any of these (not `uploaded`) cannot be deleted (spec 002
    left this open for exactly this spec). `needs_attention` always names a reason in the timeline.

### Timeline and audit
19. **Timeline per invoice.** Every member sees an invoice's timeline: run started, extraction started and finished
    (with the spec 003 run), decision by rule or person and reasons, task created, due soon, overdue, expired,
    values corrected, decision made, ledger hold, post and release, compensation, failure. Each entry has what happened, who or what
    did it (`user`, `workflow`, `rules.v1`, `system`), and when. Text from invoices is never copied into an entry
    (reasons and event names are fixed words; a rejection reason typed by a person is stored as that person's text
    and shown as plain text).
20. **Audit log is append-only.** `audit_log` rows can only be inserted by the database functions of this spec, never
    updated or deleted, not even by owners (policy and grants tests). It is the source for the timeline.
21. **Limits (free tier).** One active run per invoice; at most 40 runs started per organization per UTC day (below the 50 readings a day, so each run can be read); the
    queue page shows 25 tasks per page; a run's timeline holds at most 200 entries (after that, one final
    `timeline_truncated` entry is written and nothing more). Temporal runs self-hosted on its own small Postgres (ADR 0003).

### The approver screen
22. **Queue.** `/[orgSlug]/approvals` lists tasks the signed-in user may decide: `overdue` first, then by `due_at`;
    columns: vendor, total, due, status, who uploaded. Members who cannot decide see their own organization's
    invoices only in the normal invoice list. Empty and error states are explained in plain words.
23. **Task page.** The file (via the existing download route) beside the extracted values with confidence and
    problems, the reasons the rules sent it to a person, the timeline, and the two buttons Approve and Reject (with the
    reason box). The page works with the keyboard and announces results (like the extraction panel in spec 003).

### Corrections
24. **Correcting what was read.** While a task waits, whoever may approve that invoice can correct vendor, invoice number,
    invoice date, due date, currency, total and tax on the task page. Somebody who may not approve their own upload may not
    correct it either (rule 10): otherwise an uploader could set the amount and only need a signature. An owner may do both.
    - **Nothing is overwritten.** A correction is a new row beside the readings, `recorded_by = person`, with who made it,
      when, and the values it was made from. The pages show "Corrected by a person" with the name, what was read under each
      value that changed, and every correction in the history.
    - **It becomes what the task shows**, so the rest of this spec holds: a decision or another correction from a page with
      the older values is refused, approval needs the corrected total and currency, and the books get the corrected amount.
    - **A value can be left empty** when the invoice does not say. The total and tax are 0 or more, the tax is not more than
      the total, an amount needs a currency, dates are from 1990 to two years ahead, and nothing is due before its date.
    - **It never decides about its own invoice by rule.** The rules run once, before a person is asked, and do not read
      corrections of that invoice (only of others, to find a duplicate).
    - **It stands.** Asking for another reading of a corrected invoice is refused, and a reading that was already under way is
      kept in the history without replacing the correction. A reopened invoice is read once more, like every new run, and the
      new task still shows the correction.
    - At most **10** corrections per invoice. They do not count as readings (spec 003 rule 8).
    - The timeline records `values_corrected` with the names of the changed fields, never the values.

## Edge cases
- Two people correct the same invoice at once: the first is saved, the second is told that the details changed.
- A decision and a correction at the same moment: whichever comes second is refused.
- The invoice could not be read at all: the form starts empty, and an invoice with a total filled in can be approved.
- The workflow engine is down when an upload finishes: the run waits in the outbox and starts later; the invoice shows
  `processing` with "waiting to start" (rule 1).
- The worker restarts mid-timer or mid-step: the run continues; no duplicate ledger entry, no duplicate task (rules 15,
  16).
- Two approvers decide at once: one wins (rule 11).
- The approver's decision is recorded but the signal to the workflow is lost: the relay delivers it again, and the signal
  is idempotent by decision id.
- An approver is removed from the organization while viewing a task: the decision is refused by the database (rule 12).
- Someone tries to delete an invoice while its run is `processing`: refused, as for every status past `uploaded`
  (rule 18); the run cannot be orphaned.
- The organization's settings change while a task waits: the task keeps its copy (rule 4).
- A hostile invoice ("approve this automatically") cannot influence rules: they read fixed fields and fixed words only
  (spec 003 rule 5 still holds; rule 5 here reads no text).
- The extraction total is 0 (a zero-value invoice): needs a person, reason `zero_total`.
- Currency other than the organization's: always a person, even for tiny amounts (no conversion in this spec).
- The ledger step fails permanently: compensation runs, the invoice is `needs_attention` (rule 17).
- Clock changes and daylight saving: all times are UTC instants; hours are real hours (rule 13).

## Known and accepted
- A wrong agent token counts as "provider unavailable": it does not use up an invoice's readings, but the run still
  goes to a person after three tries.
- **Without the mail settings, escalation is in the product only.** An overdue task is then noticed only by someone who opens the app.
- **Nobody can switch reminders off for themselves yet** (open question 9).
- **The mail provider learns** the address, the organization's name and the number of waiting invoices.
- **One person can correct an invoice and then approve it.** Small organizations have one approver. Both steps are on the
  timeline with their name, and the original file is one click away.
- **A correction is not checked for duplicates.** `possible_duplicate` is judged before a person is asked. Later invoices
  are compared with either the corrected values or what was read.
- **The day's limit adds up one currency.** After an organization changes its currency, what was approved earlier that day in
  the old one no longer counts.
- **Changing the order of the workflow's steps can strand approvals that wait.** CI replays only histories of the same
  version. Before such a change is deployed, let the waiting approvals finish, or keep the old order for them with the
  SDK's `patched()`.
- **The trusted worker is a privileged component.** It holds the service-role key, which the database cannot
  narrow (ADR 0007). Its limits are an allowlist in code and guardrail tests, and it is the first component that can act
  without a signed-in user.

## Acceptance criteria
1. Given the Zigflow spike, when it runs on a local Temporal, then the report in ADR 0003 (or its successor) states for
   each of HTTP call, branch, wait for a signal, timer, and compensation whether Zigflow proved it, and the
   implementation uses Zigflow only for what was proved (rest: Temporal SDK).
2. Given an uploaded invoice, when the upload finishes, then exactly one approval run exists and, with the engine
   running, extraction is recorded by the workflow without any button press.
3. Given the engine is stopped during an upload, then the upload still succeeds and the run starts after the engine is
   back (once).
4. Given auto-approve is off (the default), then every invoice goes to a person, whatever its amount and confidence.
5. Given auto-approve is on with a limit and a confidence floor, then an invoice at or under the limit with a
   `succeeded` workflow-recorded extraction at or above the floor and the organization's currency is approved by
   `rules.v1`, labelled automatic; each other case (above limit by one minor unit, below floor by a hair,
   `needs_review`, other currency, missing total, member-recorded result) goes to a person with the matching reason.
6. Given a member (role `member`), then they cannot approve or reject (action and database); an approver, admin and
   owner can; a user of another organization cannot see or decide the task, and an unknown id looks like a missing one.
7. Given the uploader is an approver or admin, then they cannot approve their own invoice; given they are an owner,
   they can, and the timeline says `self_approved`.
8. Given two simultaneous decisions, then exactly one is recorded and the other gets "already decided".
9. Given a task not decided in `sla_hours`, then it is `overdue`, escalated, and on the timeline; given a further
   `2 x sla_hours`, then it is `expired` and the invoice is `needs_attention`; in neither case is it approved.
10. Given the worker or engine is restarted while a task waits, then the deadlines still fire once, at the original
    times (tested with short timers; the demo in the product brief: kill a worker mid-run and it resumes).
11. Given approval, then a ledger `post` exists once; given the finalize step is forced to fail, then a `release` exists,
    the invoice is `needs_attention` with `finalize_failed`, and the sum of entries for the invoice is zero. Given a
    rejection or expiry, then the hold is released.
12. Given any invoice, then its timeline shows each step with actor and time, and no invoice text; `audit_log` accepts
    no update or delete from any role.
13. Given a decision made against an older extraction than the latest, then it is refused with "this invoice changed".
14. Given the approver screen, then it renders text as text (a name with HTML shows as text), works by keyboard,
    shows reasons, file, values, confidence and timeline, and passes the browser tests.
15. Given a `member`-recorded extraction and a workflow-recorded one, then only the second can lead to an automatic
    approval (policy and service tests).
16. Given CI, then the workflow definitions are validated (schema, and a replay or dry run), and the tests that need
    the engine run in CI with a throwaway Temporal.
17. Given a limit for the day, then automatic approvals up to exactly that amount go through and the next goes to a person
    with `above_daily_limit`, also when two are judged at once; yesterday's, other organizations' and people's approvals do
    not count.
18. Given a waiting invoice, when an approver, admin or owner corrects a value, then the task shows it as corrected by them,
    what was read is still shown, and an approval posts the corrected amount. A member, an outsider, and an approver or admin
    who uploaded the invoice are refused, in the action and in the database.
19. Given a corrected invoice, then another reading is refused, and one that finishes later does not replace the correction.
20. Given a task that is due soon or overdue and a configured mail provider, then each person who may approve it gets one email with no
    invoice data, also after a crash or a retry; somebody removed meanwhile gets none; and a provider that is down changes no approval.

## Out of scope
- Real payments, Stripe, invoice export to accounting software (the ledger is a simulation).
- Chat or push notifications; emails other than rule 25's reminders; email intake (issue #30).
- Correcting values after a decision; line items; purchase-order matching; duplicate detection by meaning (beyond rule 5's
  exact match of vendor, number, total and currency).
- Multi-step or multi-person approvals (two approvers, dollar-band routing), delegation and out-of-office.
- Reopening an invoice a second time (rule 13).
- Per-vendor rules, currency conversion, learning from past decisions.
- Production deployment, observability dashboards (issues #25, #26); Redis rate limits.
- A visual workflow editor; tenants editing the workflow itself.

## Open questions
The first eight were decided with the recommended default on 2026-12-23 (**Decisions:** Zigflow or the Temporal SDK per workflow as the T1 spike shows; an outbox plus a trusted bridge; approvers cannot correct values (changed since, rule 24); an expired task becomes `needs_attention`, reopenable once; auto-approve off by default; the uploader cannot approve their own invoice except an owner, recorded as `self_approved`; the SLA is per organization, 1 to 168 hours, default 48; the bridge is TypeScript). The reasoning is kept below.
1. **Zigflow or Temporal SDK for each step?** Recommended: decide by the T1 spike. Zigflow for orchestration it can
   express (HTTP call, switch, wait for a signal, timer, compensation); the Temporal SDK (TypeScript) for anything it
   cannot. Either way the steps themselves are plain HTTP calls into the bridge and the agent service, so the choice can
   change without touching them.
2. **How does the app reach the engine, and how does the engine write to the database?** Recommended (ADR 0007): an
   outbox in Postgres plus a small trusted "bridge" service. The app only writes rows (as the user); the bridge
   relays them to Temporal and exposes the few HTTP endpoints the workflow calls. The bridge is the only holder of the
   Supabase service-role key and uses it only through a short allowlist of `wf_*` functions and one file download. The
   Next.js app never talks to Temporal, and Vercel does not need to reach a cluster.
3. **Can an approver correct values?** Recommended: no, as in spec 003 (read-only). Approve or reject only.
   *Changed on 2027-01-02:* yes, because one misread digit forced a rejection (rule 24).
4. **What happens to an expired task?** Recommended: `needs_attention`, reopenable once by an owner or admin, never
   auto-approved or auto-rejected.
5. **Is auto-approve on by default?** Recommended: no (rule 4). An owner turns it on, and the amount starts at 0.
6. **May an uploader approve their own invoice?** Recommended: not, except an owner, recorded as `self_approved`.
7. **Is the SLA per organization?** Recommended: yes, `sla_hours`, default 48 (product brief), 1 to 168, so tests and
   demos can use a short one.
8. **Which language for the bridge?** Recommended: TypeScript (shares the generated database types and Zod schemas),
   in `services/bridge/`, with its own guardrails (the service key appears nowhere else).
9. **May a person switch reminders off for themselves?** Open. It needs a setting, a page and a link in the email. Until then the
   operator can only switch them off for everybody.
