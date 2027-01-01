# 005 Tasks

One task per working session. Each task is small, ordered, and ends with passing tests.
Nothing starts before the spec is `reviewed` and ADR 0012 is accepted.

- [ ] **T1: The list and the local collector** (`ops/telemetry/`)
  - `fields.json`, `compose.yaml`, the three collector configurations, `smoke.mjs`, the `telemetry:*` commands, the CI job, a `dev-setup.md` section.
  - Done when: each configuration passes the collector's `validate` command, the smoke test passes locally and in CI, and it fails when the redaction
    processor is taken out.
- [ ] **T2: The TypeScript helper and filter** (`src/lib/telemetry/`, settings in `src/lib/env.ts`)
  - `traced`, `parseTraceParent`, the sample choice, the filtering exporter. Nothing uses them yet.
  - Done when: the unit tests cover every field and form, a broken, hanging and missing collector, and "off by default".
- [ ] **T3: The web app's spans**
  - `src/instrumentation.ts`, the Supabase `fetch`, the actions for upload, decision and another reading, error codes for swallowed errors, `trace_id` in log lines.
  - Done when: an integration test sees the upload's web spans with the right parents, a trace header from the browser is ignored, and the
    build passes without `.env.local`.
- [ ] **T4: Across the outbox** (one migration, regenerated types)
  - The function, the column, `wf_claim_outbox`, and the header on the web app's database calls.
  - Done when: pgTAP covers good, bad and missing values and the privileges, and a real upload leaves its trace id in the outbox row.
- [ ] **T5: The bridge's spans**
  - Record one history of a waiting approval **before** changing the workflow. Then the helper, `outbox.deliver`, `step.*`, `db.call`, `storage.call`, `agent.call`, and the
    trace through input, signals and steps.
  - Done when: tests with a real Temporal show one trace up to the wait, new linked traces after it, no open span while waiting, and the older
    history replays.
- [ ] **T6: The agent's spans**
  - `telemetry.py`, settings, `agent.extract`, `agent.inspect`, `agent.provider`; the locked requirements with a note on the new packages.
  - Done when: `pytest` covers the parent from the header, wrong headers, the filter, a missing collector, and no span without the right secret.
- [ ] **T7: The whole path and the marker test**
  - `e2e/telemetry.spec.ts` with the collector that does not filter. Measure the size of one invoice's trace and correct the plan's estimate.
  - Done when: one upload gives one trace across all three programs, and no marker is found in anything sent.
- [ ] **T8: Switch on and sign off** (needs spec 006's deployment, and a Grafana account the owner makes)
  - Read the free plan's limits again. The owner puts the two secrets into the cluster. Check one upload in Grafana, and that hosted Supabase passes the header on. Write
    a short guide: find an invoice by `{ span.app.invoice_id = "<id>" }`, find errors by `{ span.app.outcome = "error" }`, check the month's usage.
  - Done when: that upload is one trace in Grafana, every criterion below names a test that exists, and the spec is `implemented`.

## Acceptance criteria and planned tests
The names are planned. A task that changes one changes it here too.

| # | Acceptance criterion | Planned tests (task) |
|---|---|---|
| 1 | One trace per upload | `e2e/telemetry.spec.ts` "an upload is one trace through the web app, the bridge and the agent" (T7); `src/features/invoices/telemetry.int.test.ts` "puts the upload's database and file calls under its action" (T3); `services/bridge/test/telemetry.int.test.ts` "continues the trace of the outbox row up to the wait for a person" (T5); `services/agents/tests/test_telemetry.py` `test_continues_the_callers_trace` (T6) |
| 2 | Waits and links | `telemetry.int.test.ts` (bridge) "has no open span while a person is waited for", "puts a decision's steps in the decision's trace, linked to the upload's", "gives another reading its own trace, also beside the wait", "gives a deadline a short trace with a link" (T5) |
| 3 | Untrusted trace text | `supabase/tests/database/NN-trace-parent.test.sql` "a wrong, long, all-zero or missing header leaves the column empty and the work succeeds" (T4); `src/lib/telemetry/trace-parent.test.ts` "accepts only the strict form" (T2); `src/test/telemetry.int.test.ts` "starts a new trace whatever trace header the browser sends" (T3); bridge `telemetry.test.ts` "a wrong trace text fails no delivery and no step" (T5); `test_wrong_trace_header_starts_a_new_trace` (T6) |
| 4 | Nothing private is sent | `e2e/telemetry.spec.ts` "no marker from the denylist is in anything the programs sent", "the search finds a marker when a filter is off" (T7) |
| 5 | Filter and second filter | `src/lib/telemetry/filter.test.ts` "sends only listed fields of the right form", "never sends a real path, a status text or an event", "calls an unknown span other" (T2); the same in bridge `telemetry.test.ts` (T5) and `test_sends_only_listed_fields` (T6); `ops/telemetry/smoke.mjs` in CI (T1) |
| 6 | The lists are equal | `src/test/guardrails.test.ts` "has the same telemetry list in the web app, the bridge and the collector" (T1, extended in T2 and T5); `test_list_equals_the_shared_file` (T6) |
| 7 | Telemetry failing breaks nothing | `src/lib/telemetry/traced.test.ts` "runs the work once and returns its result when telemetry throws", "throws away spans when the queue is full", "stops within 3 seconds with a collector that hangs" (T2); bridge `telemetry.test.ts` "delivers and runs steps with the collector gone" (T5); `test_answers_the_same_without_a_collector` (T6) |
| 8 | Off by default | `src/lib/env.test.ts` "telemetry is off without an address" (T2); bridge `config.test.ts` and agent `test_config.py`, the same (T5, T6); the CI build step (T3) |
| 9 | Swallowed errors | `src/features/invoices/telemetry.int.test.ts` "records a fixed code when the upload's database call fails" (T3); `src/lib/log.test.ts` "adds the trace id to a line written during a traced request" (T3) |
| 10 | No noise | bridge `telemetry.test.ts` "makes no span for a round without work" (T5); `test_no_span_for_health_or_refused_calls` (T6) |
| 11 | Local collector | CI job `Telemetry (collector)`: `validate` and `npm run telemetry:smoke` (T1) |
| 12 | The same sample choice | `src/lib/telemetry/sample.test.ts` "chooses by trace id and ignores the flag" (T2); bridge `telemetry.test.ts` and `test_sample_choice`, with the same table of ids (T5, T6) |
| 13 | Grafana's secrets | `src/test/guardrails.test.ts` "names the Grafana address and token only in the collector's files" (T1) |
| 14 | Waiting approvals survive | `telemetry.int.test.ts` (bridge) "replays an approval recorded before tracing" (T5) |
