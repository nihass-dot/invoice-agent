# 003 Plan

Written for the draft spec. Items marked "(open question N)" follow the spec's open questions and may change.

## Approach
Two new pieces, joined by one HTTP call:

1. **Agent service** (`services/agents/`, Python 3, FastAPI): `POST /v1/extract-invoice` takes the file bytes and the
   expected SHA-256, re-checks them, asks the model provider for a strict JSON answer, validates it and returns it.
   It holds the provider key and nothing else of value. It has no database client and no Supabase key (ADR 0005).
2. **Web side** (`src/features/extractions/`): a server action starts a run, downloads the file with the user's own
   session, calls the agent, validates the answer with Zod and records it through database functions that check
   membership. The invoice page shows the latest run and the history.

The run row is created **first** (`running`) so limits and "one at a time" are database rules, then the agent is
called, then the row is finished or failed. This mirrors the upload design in spec 002: no state that only exists
in memory.

Key trade-off: the call runs inside one request for now (45 s timeout), against the constitution's "slow work
lives in workflows". It is bounded, visible (the row says `running`), and spec 004 replaces the caller. ADR 0005.

## Data
Migration `YYYYMMDDHHMMSS_invoice_extractions.sql` (timestamp chosen when written).

`extraction_status` enum: `running`, `succeeded`, `needs_review`, `failed`.

`invoice_extractions`:
- `id uuid pk`, `org_id uuid not null` (references `organizations`, cascade), `invoice_id uuid not null` (references
  `invoices`, cascade), `requested_by uuid` (references `auth.users`, set null),
- `status`, `started_at`, `finished_at`, `error_code text` (a fixed set, checked), `error_detail text` (short, never
  raw model output or invoice text beyond 200 characters, stripped of control characters),
- result columns, all nullable: `vendor_name text` (max 200), `invoice_number text` (max 100), `invoice_date date`,
  `due_date date`, `currency text` (check `~ '^[A-Z]{3}$'`), `total_minor bigint`, `tax_minor bigint`,
  `confidence jsonb` (per field, 0 to 1, validated by a check function), `overall_confidence numeric(4,3)`,
  `problems text[]` (plausibility reasons),
- provenance: `model text`, `prompt_version text`, `provider text`, `input_tokens int`, `output_tokens int`,
  `duration_ms int`, `used_vision boolean`.
- Checks: result columns are null unless status is `succeeded` or `needs_review`; `finished_at` set unless `running`.
- Indexes: `(org_id, invoice_id, started_at desc)`; `(org_id, started_at)` for the daily count;
  a unique partial index on `(invoice_id) where status = 'running'` (rule 9, backed up by the function).

RLS (ADR 0001): select if `is_org_member(org_id)`. **No** client insert, update or delete (grants revoked, `anon`
has nothing). Writes go through three `security definer` functions with `set search_path = ''`, executable by
`authenticated` only, error codes as message text like spec 002:
- `start_extraction(invoice)`: checks membership of the invoice's organization (unknown and foreign invoices both
  `not_found`), status `uploaded`, releases `running` rows older than 5 minutes as `failed/timed_out`, enforces the
  per-invoice, daily and in-progress limits (locking the organization row so concurrent starts are serialized, as in
  spec 002), inserts the `running` row and returns its id plus the invoice's hash, type and size. Codes:
  `not_authenticated`, `not_found`, `run_in_progress` (the app finds the running run through RLS to point at it),
  `too_many_running` (fresh runs only, in any organization), `invoice_run_limit`, `daily_limit`. Amounts are capped at
  10^15 minor units by a table check.
- `record_extraction(run, fields...)`: caller must be the requester, still a member, run still `running`; stores
  the validated result and sets `succeeded`, or `needs_review` when `problems` is not empty. Re-checks the check
  constraints. Codes: `not_found`, `already_finished`, `invalid_result`.
- `fail_extraction(run, error_code, detail)`: same caller checks (`not_found`, `forbidden`, `already_finished`); the
  code must be one of the fixed set (`invalid_error_code` otherwise); the detail is stripped of control characters and cut
  to 200 characters; sets `failed`.
- `list_extractions(invoice)`: the invoice's runs, newest first, for members only (an empty set otherwise). It exists
  because spec rule 8 says a stale run is reported as `timed_out` "the next time anyone looks": the function persists
  that release before returning rows. Plain `select` through RLS also works, but shows a stale run as `running`.
- `valid_extraction_confidence(jsonb)`: a helper used by a table check (only the seven field names, numbers 0 to 1).
- Plausibility problems are stored, not refused: the table accepts implausible dates and negative amounts when
  `problems` explains them (`needs_review`). Checks refuse only the structurally impossible (bad currency format, over-long
  text, confidence out of range, result columns on an unfinished run, `succeeded` with problems).

Policy tests (pgTAP, new file): isolation, no direct writes, every function and code, limit boundaries (3rd and 4th
run, 50th and 51st, 2 running), stale release, `anon` nothing. The generic `11-tenant-table-rules` file covers the
new table automatically.

## Contracts
Agent request (multipart): `file` (bytes), `expected_sha256`, `expected_content_type`, `request_id` (8 to 64 of `A-Za-z0-9-`, echoed as `X-Request-Id`). Header
`Authorization: Bearer <AGENT_SERVICE_TOKEN>`, compared in constant time.

Agent response (also a Pydantic model in Python and a Zod schema in `features/extractions/schema.ts`, kept in sync by
a shared fixture file that both test suites read): 
`{ fields: { vendor_name, invoice_number, invoice_date, due_date, currency, total_minor, tax_minor } (nullable),
confidence: { <field>: 0..1 }, overall_confidence, problems: string[], provenance: { model, prompt_version,
provider, input_tokens, output_tokens, duration_ms, used_vision } }` or `{ error: { code, detail } }`.
Unknown properties are rejected, not ignored. Every refusal is `{error: {code, detail}}` with HTTP 401 (`unauthorized`), 400/422 (`bad_request`), 413/422 (`file_refused`), 422 (`file_mismatch`), 502 (`invalid_answer`), 503/429 (`provider_unavailable`/`provider_quota`) or 500 (`internal_error`); `detail` is a fixed word. The full table is in `services/agents/README.md`.

Provider interface (T3): `extract(ExtractionRequest) -> ProviderReply`. The request carries the verified file, the two prompts and the prompt version; the reply carries the model's raw text plus model, provider, token counts and `used_vision`. The service measures the duration itself and never takes provenance or problems from the model.

Packaging note: the prompt files are package data under `agent_service/prompts/`. The service runs from source today; the Dockerfile (the deployment spec, #26) must copy them, and a test fails if they cannot be loaded.

Python dependencies (added in T2, pinned in `services/agents/requirements*.txt`): `fastapi`, `uvicorn`, `python-multipart` (service and multipart parsing), `pydantic` (strict answer shape), `pillow` (read an image's size from its header only), `pypdf` (page count and encryption check, pure Python); development: `pytest`, `httpx`, `ruff`, `mypy`. The provider SDK is added in T6.

Env: `AGENT_SERVICE_URL` and `AGENT_SERVICE_TOKEN` (server-only, optional until configured) added to
`src/lib/env.ts` under a separate server schema so they never reach the browser bundle. In the agent:
`AGENT_SERVICE_TOKEN`, `EXTRACTION_PROVIDER` (`fake` or the chosen one), `PROVIDER_API_KEY`. No secret in the repo.

Prompt: lives in `services/agents/agent_service/prompts/extract_invoice.v1.md` (system) and `extract_invoice.v1.user.md` (user turn), versioned by file name; `prompt_version` is recorded and a test pins the hashes. The document is passed as an attached file part, never pasted into prompt text; the system instruction says it is untrusted.
The model is called with structured-output or JSON mode where the provider supports it and **no tools**.

## Components touched
- `services/agents/`: FastAPI app, `inspect` (type, size, page count, hash), `providers/` (`base`, `fake`, one real),
  `extract` (prompt, one call, parse, normalize, plausibility), `prompts`, `currencies`, `main`, tests (pytest), `Dockerfile` (for k3d later), `README`.
- `src/features/extractions/`: `schema.ts`, `service.ts` (pure; calls a repo and an agent client through
  interfaces), `repo.ts` (the only DB access: the three functions and reads), `agent-client.ts` (HTTP, timeout 45 s,
  no redirects, never logs bodies), `actions.ts`, `messages.ts`, `queries.ts`.
- `src/app/[orgSlug]/invoices/[invoiceId]/`: an "Extraction" panel (Suspense-wrapped, request data inside it), a
  "Run extraction" form (server action), history list. Text rendered as text.
- `src/test/guardrails.test.ts`: the agent client is the only code that calls `AGENT_SERVICE_URL`; no provider SDK
  or key reference in `src/`; the browser bundle never references the agent token.
- `.github/workflows/ci.yml`: a Python job (lint, type check, pytest) and the e2e job starts the agent with the fake
  provider.
- `docs/dev-setup.md`: how to run the agent locally.

## Testing
| Level | What |
|---|---|
| pytest (agent) | file re-check (hash, type, size, pages, pixels), schema strictness, plausibility rules, auth (no secret, wrong secret), the fake provider, injection samples, provider errors mapped to codes |
| Eval (agent) | 20 synthetic labelled invoices (PDF text, scanned image, photo-like JPEG, other languages, credit note, two totals); per-field accuracy report committed to `docs/specs/003-invoice-extraction/eval.md`; CI runs it on recorded fake answers to catch schema or plausibility regressions, and a manual command runs it against the real provider |
| Unit (Vitest) | service orchestration with fake repo and fake agent (call order: start row, download, call, record; every failure path ends in `fail_extraction`), schema, messages |
| pgTAP | as in Data |
| Integration (real local Supabase + fake agent) | a real run end to end, limits, isolation between organizations, stale `running` release, removed member cannot record |
| End to end (Playwright, fake provider) | run extraction and see the fields; failure message when the agent is down; a hostile vendor name shows as text; member of another organization gets the same not-found |

Acceptance criteria 1 to 12 in `spec.md` map to these; T7 records the map in `tasks.md`, as spec 002 did.

## Risks and rollback
- **Prompt injection through the file.** Mitigations are structural (no tools, no data access, strict schema,
  plausibility rules, text-only rendering), not just a prompt. The attack-sample list is a regression test.
- **Provider terms and quota.** A free tier may train on inputs or change limits: synthetic invoices only until the
  provider is checked (open question 1). The fake provider keeps CI independent of any quota.
- **Cost.** Per-run token counts are recorded; the caps in rule 8 bound the worst case.
- **Wrong numbers look right.** Confidence and plausibility reduce this but do not remove it; that is why nothing
  is approved from this spec and spec 004 keeps a human in the loop.
- **Hostile files.** Page and pixel limits, size limit, and no rendering of PDF content with active features
  (the PDF is parsed for text and rasterised, never opened by a viewer that runs scripts).
- **Long request.** 45 s may exceed a hosting plan's function time limit (check the current limit before
  deploying); the `running` row and the 5-minute release keep state honest even if the request is cut.
- **Rollback.** The table, functions and service are additive. Removing the "Run extraction" button disables the
  feature; no existing table changes.
