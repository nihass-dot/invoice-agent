# 005 Plan

Written for the draft spec. Nothing here has been built. Versions and pages were read on 2027-01-01.

## Approach
```
 Web app ──┐
 Bridge ───┼─► filter ─► OpenTelemetry Collector ─► filter again ─► Grafana Cloud (traces)
 Agent ────┘   (in each program)      └─► locally: its own output, no account
```
1. **Our own few spans, made in the few places every call already passes:** the actions, the Supabase client's `fetch`, the bridge's
   `guarded`, `db.ts`, `agent.ts`, and the agent's one endpoint. No automatic instrumentation packages: they record URLs,
   addresses and error texts, which is what rule 10 forbids. Next.js makes its spans by itself, so those are filtered.
2. **One filter before sending.** An exporter wrapper rebuilds each span from the allowlist. It copies what is allowed and does not search for
   what is forbidden, so a new private field is safe by default.
3. **The trace crosses the database as a column** (ADR 0012).

Key trade-off: we write small tracing helpers in three programs. In return we know exactly what is sent.

## Data
One migration. No new table, so no new policy.

- `public.request_trace_parent() returns text`: reads `x-approval-trace` from `current_setting('request.headers', true)`. Returns it if
  it has the form of rule 7, otherwise null. It catches every error and returns null. `search_path = ''`; no app role may call it.
- `workflow_outbox.trace_parent text default public.request_trace_parent()`, with a check for the same form. The three places that
  insert into the outbox name their columns, so the default applies and they do not change.
- `wf_claim_outbox` also returns `trace_parent`. Changing what a function returns means dropping and creating it, with the same
  privileges. The bridge running before the change ignores the extra column, so the migration goes first.
- Owners and admins can read outbox rows, so they can read the column too. It is random and harmless.
- Regenerate the types.

## Contracts

### The list
`ops/telemetry/fields.json` holds the field names, their forms and the span names. No program reads it while running. Each has its own
typed copy, and tests compare every copy and the collector's file with it.

### Settings (the same names in all three programs)
| Name | Meaning |
|---|---|
| `TELEMETRY_URL` | The collector, such as `http://127.0.0.1:4318`. `http` or `https`, without user name or password. Unset: off |
| `TELEMETRY_ENVIRONMENT` | `local` (default), `ci` or `production` |
| `TELEMETRY_VERSION` | the image's version, default `dev` |
| `TELEMETRY_SAMPLE_RATIO` | 0 to 1, default 1 |

They are read in `src/lib/env.ts` (`getServerEnv`), the bridge's `config.ts` and the agent's `config.py`. We do not use the standard `OTEL_*`
names, because the libraries read those themselves, past our validation. For the same reason T2, T5 and T6 pass every option in code.
An invalid value stops the bridge and the agent at start, like their other settings.

### Helpers
- TypeScript: `traced(name, fields, work, { parent?, link? })`. Runs `work` exactly once and returns or throws what it did.
  `parseTraceParent(text)` gives a parent or null. `currentTraceParent()` gives the text to pass on.
- Python: the same as a context manager.
- Code outside the helper's folder never imports OpenTelemetry (guardrail).

### Workflow
- `WorkflowInput` and both signals get `trace?: string`. A step's ids get `trace?: { parent?: string; link?: string }`.
- The first steps use the input's trace as `parent`. After a decision, `parent` is the signal's trace and `link` is the input's. A repeated
  reading uses its own request's trace in the same way. A deadline has only `link`.
- Workflow code makes no span and does not check the text. The step does, outside the sandbox. A wrong text must not fail a step,
  although the ids are checked strictly.

### Packages
| Program | Packages | Why these |
|---|---|---|
| Web, bridge | `@opentelemetry/api` 1.9.1, `@opentelemetry/sdk-trace-node` 2.12.2, `@opentelemetry/resources` 2.12.2, `@opentelemetry/exporter-trace-otlp-http` 0.223.3 | The newest of the 2.x line, released 2026-12-16. This line needs an `api` below 1.10 |
| Agent | `opentelemetry-sdk` 1.46.2, `opentelemetry-exporter-otlp-proto-http` 1.46.2 | Stable. The exporter brings in `requests` |
| Collector | image `otel/opentelemetry-collector-contrib:0.167.0` | The smaller `otel/opentelemetry-collector` has no redaction processor (checked in its build list) |

Looked at and not chosen:
- **OpenTelemetry JS 3.x** (`sdk-trace` 3.2.0, exporters 0.303.0). The newest, but the two packages below accept only 2.x. Staying on 2.x keeps
  them possible. Move up later, in one change for web and bridge.
- **`@vercel/otel`** 2.3.0. The Next.js guide for our version recommends it and also describes the manual way. It needs seven packages
  beside it, and mainly adds support for the edge runtime, which we do not use.
- **`@temporalio/interceptors-opentelemetry-v2`** 1.28.0 (for SDK 2.x) and **`@temporalio/interceptors-opentelemetry`** 1.28.0 (for 1.x). See ADR 0012.
- **`opentelemetry-instrumentation-fastapi`** 0.67b2. A beta. It works from hooks and exclusions, and we have one endpoint.

## Components touched
- **Web.** `src/instrumentation.ts` calls `src/lib/telemetry/`. `src/lib/supabase/server.ts` gets a `fetch` that makes `db.call` and `storage.call` and
  adds the header to calls of database functions, never to Storage or Auth. Actions are wrapped. Services do not change. `src/lib/log.ts` adds `trace_id`.
  `NEXT_OTEL_FETCH_DISABLED=1` turns off Next.js's own `fetch` spans, whose names are full URLs.
  No propagator is registered, so headers from the internet are not read (T3 proves it, with the proxy too).
- **Bridge.** `src/telemetry.ts`, `config.ts`, `worker.ts` (`guarded`), `relay.ts`, `reconcile.ts`, `db.ts`, `agent.ts`, `engine.ts`, `temporal.ts`, the workflow.
- **Agent.** `agent_service/telemetry.py`, `config.py`, `main.py`. ADR 0005 holds: no database and no tools. It gets one more
  address to send to, the collector.
- **New folder `ops/telemetry/`**: `compose.yaml`, `collector.local.yaml`, `collector.test.yaml` (no filter), `collector.grafana.yaml`, `fields.json`, `smoke.mjs`.
- **Guardrails to extend, not loosen:** who uses `fetch` in the bridge, what the engine is told (the trace text is added to the list), where
  settings are read, and that nothing is printed. The libraries' own messages are switched off.
- **Docs in the same changes:** `dev-setup.md`, `architecture.md`, `.env.example`, the services' READMEs, `progress.md`.

## Local collector
Spec 006 uses the same image in the cluster. Here it runs in Docker Compose, because that needs no cluster.

`ops/telemetry/compose.yaml`:
```yaml
name: approval-desk-telemetry
services:
  collector:
    image: otel/opentelemetry-collector-contrib:0.167.0
    command: ["--config=/etc/collector.yaml"]
    volumes:
      - ./${COLLECTOR_CONFIG:-collector.local.yaml}:/etc/collector.yaml:ro
    ports: # this computer only
      - "127.0.0.1:4318:4318"
      - "127.0.0.1:13133:13133"
```

`ops/telemetry/collector.local.yaml` (**a sketch, not run yet**; T1 validates it and completes the lists):
```yaml
extensions:
  health_check: { endpoint: 0.0.0.0:13133 }
receivers:
  otlp:
    protocols:
      http: { endpoint: 0.0.0.0:4318 }
processors:
  memory_limiter: { check_interval: 1s, limit_mib: 180, spike_limit_mib: 40 }
  redaction:
    allow_all_keys: false
    allowed_keys: [app.org_id, app.invoice_id, app.run_id, app.outcome, app.error_code, service.name] # all of fields.json
    blocked_values: ["[^@\\s]+@[^@\\s]+", "https?://.*", "eyJ[A-Za-z0-9_-]+.*"] # email, URL, JWT
    summary: info # counts what it removed: more than zero means that a program's own filter is broken
  transform:
    trace_statements:
      - set(span.status.message, "")
      - set(span.name, "other") where not IsMatch(span.name, "^(action|db|storage|outbox|step|agent)\\.[A-Za-z_]+$") # plus routes and Next.js types
exporters:
  debug: { verbosity: detailed }
service:
  extensions: [health_check]
  pipelines:
    traces: { receivers: [otlp], processors: [memory_limiter, redaction, transform], exporters: [debug] }
```
T1 also makes it drop span events, with the `filter` processor. `collector.grafana.yaml` is the same with `otlp_http` instead of `debug`. It
reads `GRAFANA_OTLP_ENDPOINT` and `GRAFANA_OTLP_AUTH` from the collector's environment.

What a newcomer types (Docker must be running; PowerShell and bash alike):
```bash
npm run telemetry:up       # docker compose -f ops/telemetry/compose.yaml up -d
npm run telemetry:smoke    # sends one test trace and checks what comes out
npm run telemetry:logs     # docker compose -f ops/telemetry/compose.yaml logs -f collector
npm run telemetry:down     # docker compose -f ops/telemetry/compose.yaml down
```
To see real traces, put `TELEMETRY_URL=http://127.0.0.1:4318` into `.env.local`, set it in the bridge's and the agent's terminals as well, start
them as in `docs/dev-setup.md`, and upload an invoice. All spans of the upload show the same `Trace ID`.

**The smoke test** (`smoke.mjs`, Node only, no packages):
1. Waits up to 30 seconds for `http://127.0.0.1:13133/`. If nothing answers it says: "The collector is not running. Start Docker, then npm run telemetry:up."
2. Sends one trace with two spans to `/v1/traces` as JSON, with a random trace id. They hold an allowed field, a field that is not allowed, an email
   address in an allowed field, a status text and an exception event. The forbidden ones contain the marker `SMOKE-PRIVATE`.
3. Reads the collector's output for up to 10 seconds.
4. Passes if the trace id, both spans and the allowed field are there, and the marker and the address are not. Prints
   `telemetry smoke test: passed`. Otherwise it says what was missing or leaked and exits with 1.

## In the cluster (for spec 006)
- Same image and `collector.grafana.yaml`. Port 4318 inside the cluster only. Health: `GET /` on port 13133.
- Two secrets, for the collector only: `GRAFANA_OTLP_ENDPOINT`, `GRAFANA_OTLP_AUTH`. The values come from the "OpenTelemetry" tile of the Grafana stack
  (https://grafana.com/docs/grafana-cloud/send-data/otlp/send-data-otlp/).
- The `memory_limiter` above fits the 256 Mi limit in spec 006's draft. If the collector is not deployed, leave `TELEMETRY_URL` unset.

## How much we send
Estimates, not measured; T7 measures them.
- One invoice: about 60 spans of 1 KB, so 60 KB. 50 GB is about 830,000 invoices a month. An organization at its limit of 100 runs a day
  sends about 180 MB a month.
- One page view: about 10 spans, so 10 KB. 50 GB is about 5 million views.
- If we come near 50 GB, lower `TELEMETRY_SAMPLE_RATIO`.
- No metrics are sent. Leave off Grafana features that make metrics from traces: they use up the 10,000 series.

## Testing
- **Unit, each program:** the filter (each field, each wrong form, spans from Next.js, unknown names), `parseTraceParent`, the sample choice, `traced` with
  failing telemetry, settings.
- **pgTAP:** the column, its form, the default with good, bad and missing headers, privileges.
- **Bridge with a real Temporal:** parents and links for an automatic approval, a decision, another reading and a deadline; replay of an older history.
- **Whole path (browser test job):** `e2e/telemetry.spec.ts` beside `workflow.spec.ts`, with the collector in its test configuration **without a filter**.
  So it sees exactly what the programs sent.
- **How redaction is tested.** Each item of rule 10 that can occur gets its own marker: the file is called `MARKER-FILENAME.pdf`, the organization's slug is
  `marker-slug`, the reason is `MARKER-REASON`, and so on. Secrets are searched for by their real values in that run. The test
  then searches everything the collector received for every marker. It first checks that the expected spans did arrive, so that an
  empty output cannot pass. A second check: with one program's filter switched off in the test, the search must find a marker.
- **CI:** a new job `Telemetry (collector)` validates the configurations and runs the smoke test. Nothing in CI sends to Grafana.
- `tasks.md` maps every acceptance criterion to named tests.

## Risks and rollback
- **Something private gets out.** Allowlist, two filters, marker tests, no exception texts. If it still happens: unset
  `TELEMETRY_URL`, and ask Grafana to delete it or let it expire after 14 days.
- **A Next.js update changes its spans.** The filter knows types and routes by list, so new ones become `other`.
- **Hosted Supabase may not pass our header on.** Not tried. T8 checks it. Until then the trace would start at the bridge.
- **Workflows that wait during the deployment.** Only an optional field is added. T5 replays an older history, and the order of steps must not change.
- **The free plan changes or is used up.** Only the collector's configuration knows Grafana. Any service that accepts OpenTelemetry can take its place.
- **Rollback:** unset `TELEMETRY_URL` and restart. No data is lost and no migration is undone; the column then stays empty.
