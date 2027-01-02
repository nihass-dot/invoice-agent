# Architecture (draft v0)

## System context
```
User ──► Next.js app ──► Supabase (Auth, Postgres+RLS, Storage)
              │
              └─ starts workflow ─► Temporal ◄─ workflow worker (in the bridge)
                                       │ HTTP calls
                                       ▼
                               Agent services (FastAPI + LLM)
                                       │
              Redis (idempotency, cache, rate limits)
   All services ──► OpenTelemetry Collector ──► Grafana Cloud
```

## Containers
| Container | Responsibility | Tech |
|---|---|---|
| Web app | UI, server actions, webhooks, auth session | Next.js App Router |
| Database | Tenant data, audit log, RLS | Supabase Postgres |
| File storage | Uploaded invoices | Supabase Storage |
| Workflow engine | Durable orchestration, timers, signals | Temporal (on our server, own Postgres) |
| Workflow definitions | The process as code | Temporal TypeScript SDK (ADR 0003) |
| Bridge | Carries work from the outbox to the engine, does the workflow's steps | TypeScript on Node (ADR 0007) |
| Agent services | Classify, extract, validate | FastAPI + LLM provider interface |
| Cache/limits | Idempotency keys, rate limits | Redis |
| Backup | Nightly encrypted copy of rows and files, and its restore | PostgreSQL tools, age, rclone (spec 011) |
| Telemetry | Traces, metrics, logs | OpenTelemetry -> Grafana Cloud |

## Where it runs (spec 006)
Supabase is hosted. Everything else is `deploy/compose.yaml` on one server with Coolify (ADR 0013, 0014). Only the web app has a
public address. Lines are networks; parts without a line cannot reach each other.
```
internet ── Coolify's proxy ── web ── redis
internet ── bridge ── agent ── internet (the model)
              └────── temporal ── temporal-db
```
GitHub Actions builds the three images for amd64 and arm64. A person starts each release (`docs/release.md`).

## Code layering (web app)
```
UI -> actions/route handlers -> services -> repos -> Supabase
      (validate, authorize)     (domain)    (only DB access)
```

## Folder plan
```
src/app/           routes only
src/features/<x>/  components, actions.ts, service.ts, repo.ts, schema.ts, tests
src/lib/           auth, db client, env, logger, otel, errors
workflows/         The Zigflow and SDK spike
services/agents/   FastAPI agent services
deploy/            Compose file, laptop variant, smoke test and scenarios (spec 006)
services/bridge/   Outbox relay, workflow and its steps; holds the service-role key (ADR 0007)
jobs/backup/       Nightly backup and restore (spec 011)
supabase/          migrations, seed, policy tests
docs/              specs, ADRs, this file
```

## Data model (initial; see specs for detail)
organizations, memberships, invitations, invoices, invoice_runs (workflow runs),
approvals, audit_log. Every tenant table has `org_id` and RLS.

## Key flows
1. **Upload:** action validates -> stores file -> finishes the invoice row and queues its run in the outbox -> the bridge
   starts the workflow. The upload does not need the engine.
2. **Workflow:** classify -> extract -> validate -> switch(auto | human). Human path waits on a
   signal with an SLA timer; failure triggers compensation.
3. **Decision:** the approver's action records the decision and queues a signal; the bridge delivers it and the workflow
   carries it out.

## Non-functional targets (to confirm)
- Tenant isolation: proven by automated policy tests
- Durability: workflow resumes after worker restart
- Free-tier fit: Temporal on own small Postgres, app data on Supabase free
- Observability: one trace spans UI action -> workflow -> agent call -> DB write

## Risks
- Zigflow can lose a decision without an error when a wait has several deadlines, so approvals use the SDK (ADR 0003)
- Free-tier limits (Supabase pausing, Redis command caps, LLM quotas)
