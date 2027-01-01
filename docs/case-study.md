# Case study: an approval that survives a restart

An outline. Each part links the decision record with the full reasoning.

## The problem
Small businesses approve invoices by email. Approvals stall or get lost, some invoices are paid twice, and nobody can say
later who decided what. ([Product brief](product-brief.md))

## The goal
Read an invoice, let fixed rules or a person decide, and keep a record of every step. An approval can wait for days, so it must
survive a restart of any program. ([Spec 004](specs/004-approval-workflow/spec.md))

## The decisions
1. **Keep organizations apart in the database.** All share the same tables, and Postgres row level security decides who sees which
   row. Policy tests check it. ([ADR 0001](adr/0001-multitenancy-with-rls.md), [ADR 0002](adr/0002-supabase-js-no-orm.md))
2. **Never half an invoice.** The database announces, checks and confirms each upload, and files are private.
   ([ADR 0004](adr/0004-invoice-file-storage.md))
3. **Give the reader no power.** The service that talks to a model gets one file and returns values. It has no database and no
   tools, so an invoice that says "approve me" can change nothing else. ([ADR 0005](adr/0005-agent-service-boundary.md))
4. **Test the workflow tool first.** The plan was Zigflow, which describes workflows in YAML. A small test found that it can lose a
   decision when several deadlines run. The approval is written with Temporal's TypeScript SDK instead.
   ([ADR 0003](adr/0003-temporal-and-zigflow-for-orchestration.md))
5. **A small trusted bridge.** The web app only writes rows, as the signed-in person. The bridge carries them to Temporal and does
   the steps, so the web app needs neither the engine nor a powerful key.
   ([ADR 0007](adr/0007-workflow-bridge-and-trusted-recorder.md))
6. **Say no for now.** Invoices do not arrive by email: a sender is easy to fake.
   ([ADR 0008](adr/0008-no-email-intake-in-mvp.md))
7. **Limits that do not block work.** If Redis is down, requests go on and the database's own limits still hold.
   ([ADR 0009](adr/0009-redis-for-request-limits.md))

## One invoice, start to end
Upload, outbox, bridge, workflow, reading, rules, a person, a simulated ledger entry, done. The picture is in the
[README](../README.md#how-it-works).

## The proof
- Stop the bridge and Temporal while an invoice waits, decide, and start them again. The approval finishes once, and the
  timeline shows it. Do it yourself: [demo, step 6](demo.md#6-stop-everything-in-the-middle-of-an-approval). An automated test
  also stops both during a wait.
- Every acceptance criterion of the approval spec names its tests, and another test checks that they exist.
  ([Tasks](specs/004-approval-workflow/tasks.md))

## What is not proven
- **Reading quality.** No real model has been run. The Gemini adapter was written from its documentation
  ([ADR 0006](adr/0006-gemini-first-real-provider.md)), and the [evaluation report](specs/003-invoice-extraction/eval.md) holds
  only the stand-in's numbers. The first real run is task T6b of [spec 003](specs/003-invoice-extraction/tasks.md).
- **Real use.** There is no hosted version, no users, and no figures for time saved or cost per invoice.

## What I would do next
1. Run the evaluation with a real model and publish the result, good or bad.
2. Let an approver correct a wrong value.
3. Host it, with monitoring.
4. Send a message when a deadline is near.
