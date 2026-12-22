# 003 Tasks

One task per working session. Tick a task only when its tests pass. See `plan.md` for design.
Resolve the spec's open questions (status `reviewed`) before starting T1. T2 to T4 only need the fake provider.

- [ ] **T1: Database (tables, functions, policies only)**
  - Migration: `extraction_status`, `invoice_extractions`, `start_extraction`, `record_extraction`, `fail_extraction`, grants, RLS, indexes. Regenerate types (`npm run db:types`).
  - Done when: a new pgTAP file covers isolation between organizations, no direct writes, every function and every error code, the limit boundaries (3rd and 4th run per invoice, 50th and 51st per day, 2 running), provider failures not counting towards the invoice limit, stale `running` release, removed member, `anon` has nothing; `11-tenant-table-rules.test.sql` still passes. Mutation-check at least: a policy without the membership check, a limit off by one, and the stale release.
- [ ] **T2: Agent service skeleton and file re-check (Python, no model)**
  - `services/agents/` with FastAPI, `POST /v1/extract-invoice`, shared-secret auth (constant time), the file re-check (hash, type from bytes, size, PDF pages, image pixels), the response models, the fake provider, a health route, pytest, lint and type check, a README, and a CI job.
  - Done when: pytest covers no secret, wrong secret, hash mismatch, wrong type, oversize, too many pages, too many pixels, a valid PDF/PNG/JPEG reaching the fake provider, and unknown response fields being rejected. The model is never called when auth or the file check fails (asserted).
- [ ] **T3: Extraction logic, prompt and plausibility rules (still fake provider)**
  - `prompts/extract_invoice.v1.md`, the provider interface, JSON validation, the plausibility rules of rule 6, error codes of rule 11, token and timing provenance.
  - Done when: pytest covers invalid JSON, extra field, wrong type, negative total, tax above total, bad currency, impossible and out-of-range dates, due before invoice date, provider errors mapped to codes, and the attack samples (instructions in the document, in the vendor name, as fake "system" text, with markup) never change the fields or cause any call other than the provider.
- [ ] **T4: Web side: service, repo, agent client, action**
  - `features/extractions` (`schema`, `service`, `repo`, `agent-client`, `actions`, `messages`), server-only env variables in `src/lib/env.ts`, guardrail tests.
  - Done when: unit tests cover the call order and that every failure ends in `fail_extraction`; integration tests (real Supabase, the real agent running with the fake provider) cover a successful run, every limit, isolation between organizations, a removed member, a stale `running` row, and the agent being down (`provider_unavailable`). Guardrails: the agent token and URL are only read in `env.ts` and used only in `agent-client.ts`, never reach the browser bundle.
- [ ] **T5: Invoice page panel**
  - Extraction panel and history on the invoice detail page, "Run extraction" form, plain messages, text rendered as text, confidence and provenance shown, accessible status updates.
  - Done when: Playwright tests (fake provider) run extraction and see the fields, see the failure message with the agent stopped, see a hostile vendor name as text, and a non-member sees the same not-found; `npm run build` passes with no env variables.
- [ ] **T6: Evaluation set and the real provider**
  - 20 synthetic labelled invoices, the evaluation command, the first accuracy report in `eval.md`, one real provider behind the interface after checking its current free quota, price, vision support and data terms (record the decision in ADR 0005 or a new ADR).
  - Done when: the report lists per-field accuracy, the floor is set from the first run and enforced on recorded answers in CI, the real provider is used only when `EXTRACTION_PROVIDER` selects it, and no key is in the repo or logs.
- [ ] **T7: Hardening and sign-off**
  - Run the review checklist (every table private and behind RLS; no service-role key; secrets only in the agent env; no logging of bodies or tokens; agent has no DB access), extend `src/test/guardrails.test.ts`, map every acceptance criterion to a named passing test in this file, update `docs/progress.md` and `docs/dev-setup.md`, set the spec to `implemented` and ADR 0005 to `accepted`.
  - Done when: full CI is green (including the new Python job) and each acceptance criterion in `spec.md` has a named passing test noted here.
