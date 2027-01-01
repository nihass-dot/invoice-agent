# Agent service

A small FastAPI service that reads an invoice file and returns extracted fields as JSON (spec 003, ADR 0005).
It is stateless and has **no** database client, no Supabase key and no tools. The web app sends it the file bytes
and records the answer itself.

## Contract (T2, T3)
- `GET /healthz`: `{"status": "ok"}`, no secret needed.
- `POST /v1/extract-invoice`, header `Authorization: Bearer <AGENT_SERVICE_TOKEN>`, multipart form:
  `file` (the bytes), `expected_sha256` (64 lowercase hex), `expected_content_type`
  (`application/pdf`, `image/png` or `image/jpeg`), `request_id` (8 to 64 of `A-Za-z0-9-`, echoed as `X-Request-Id`).
- Success: `200` with `{fields, confidence, overall_confidence, problems, provenance}` (see `agent_service/models.py`), headers `X-Request-Id` (echoed) and `Cache-Control: no-store`.
- Every failure, including the framework's own (unknown path, wrong method, broken multipart body), is `{"error": {"code", "detail"}}`. `detail` is a short fixed word, never text from the file or the model.
- An answer is accepted only if the database could store it. What the model says is cleaned or flagged to get there (see "How the answer is made"), and what cannot be stored is refused.

| Status | code | Meaning |
|---|---|---|
| 401 | `unauthorized` | missing or wrong secret (checked before the body is read) |
| 400, 422 | `bad_request` | a malformed request (`detail` lists field names only) |
| 404, 405 | `bad_request` | unknown path (`not_found`) or wrong method (`method_not_allowed`), after authentication |
| 413, 422 | `file_refused` | empty, too large (over 4 MiB), too many pages (over 10), too many pixels (over 25 MP), unreadable, or an encrypted PDF (even one that opens without a password: decrypting would need an extra dependency) |
| 422 | `file_mismatch` | the bytes are not the declared type (`detail: type`) or hash (`detail: hash`) |
| 502 | `invalid_answer` | the model's reply was not exactly the expected JSON object (`detail: not_json` or `shape`) |
| 503, 429 | `provider_unavailable`, `provider_quota` | the model provider could not answer |
| 429 | `provider_quota` (`detail: rate_limit`) | more than `AGENT_MAX_PER_MINUTE` requests in a minute (1 to 600, default 30), checked after the secret and before the body is read. Counted in memory, so run one process. `/healthz` is never limited |
| 500 | `internal_error` | anything unexpected (no internals are returned) |

The codes after `bad_request` are the ones the database stores for a failed run.

## How the answer is made (T3)
1. The service re-checks the file, then calls the provider **once** (no retries, no tools). The provider gets the
   file as a file part plus the versioned prompt (`agent_service/prompts/extract_invoice.v1.md` and `.user.md`); the
   document is never pasted into the prompt text. The provider returns the model's raw text and facts about the call.
2. **Parse**: the text must be exactly one JSON object (one markdown fence around it is tolerated, in any letter case; prose, a second
   object, duplicate keys, `NaN` or more than 20,000 characters are not). Its shape is `fields` (seven keys, each a
   value or `null`), `confidence` (a number from 0 to 1 per found field) and `overall_confidence`. Any other key,
   including `problems` and `provenance`, or a wrong type, is `invalid_answer`: nothing is extracted from a reply
   that is not that object.
3. **Normalize** (the database cannot hold some values, so they are cleaned or dropped, and `problems` says so):
   control characters become a space, and characters that print as nothing (zero-width, direction-changing, "tag",
   private-use, unassigned) are removed, both reported as `<field>_cleaned`; runs of ordinary whitespace collapse
   silently; text over 200 (vendor) or 100 (invoice number) characters is cut; a date that is not a real `YYYY-MM-DD` date, a currency that is not three
   ASCII letters, or an amount beyond 10^15 becomes `null`. A currency is upper-cased without comment.
4. **Plausibility** (values that can be stored but look wrong are kept and flagged, for a person to decide):
   negative total or tax, tax above total, a date before 1990-01-01 or more than two years ahead, a due date before
   the invoice date, a three-letter code that is not an active ISO 4217 currency, nothing found at all.
5. The service adds the provenance (model, provider, tokens, prompt version, the duration it measured itself) and
   validates the final result again.

`problems` holds only these fixed words, never text from the document or the model:
`vendor_name_cleaned`, `vendor_name_truncated`, `vendor_name_unreadable`, `invoice_number_cleaned`,
`invoice_number_truncated`, `invoice_number_unreadable`,
`invoice_date_unreadable`, `due_date_unreadable`, `currency_unreadable`, `total_out_of_range`, `tax_out_of_range`,
`confidence_missing` (a found value without a confidence gets 0), `negative_total`, `negative_tax`,
`tax_exceeds_total`, `invoice_date_out_of_range`, `due_date_out_of_range`, `due_before_invoice`,
`unknown_currency`, `no_fields_found`. The web app stores a result with problems as `needs_review`.

To change the prompt, add a new version (`extract_invoice.v2.md` and `.user.md`) and switch `PROMPT_VERSION`; a test
pins the hashes of released versions.

## Writing a provider (T6)
Implement `ExtractionProvider` (`agent_service/providers/base.py`): `extract(request) -> ProviderReply`. Send
`request.system_prompt` and `request.user_prompt` and attach `request.file` as a file or image part; offer the model no
tools; do not retry; raise `ProviderError("provider_unavailable" | "provider_quota")` (a code, never the provider's
message) when the call fails. Return the model's text untouched: the service parses and checks it.

## Run it locally
Needs Python 3.12 or newer.

```bash
cd services/agents
python3 -m venv .venv && . .venv/bin/activate        # or: uv venv && . .venv/bin/activate
pip install -r requirements-dev.txt                   # or: uv pip install -r requirements-dev.txt
export AGENT_SERVICE_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"   # at least 32 characters
export EXTRACTION_PROVIDER=fake                                                                 # required, no default
uvicorn --factory agent_service.main:create_app --port 8001
```
`EXTRACTION_PROVIDER` has no default: the service refuses to start without it, so a deployment that forgets it cannot
quietly serve invented answers. `fake` is a deterministic answer (no model, no network). `gemini` calls Google Gemini
over HTTPS (ADR 0006) and also needs `PROVIDER_API_KEY` (a key from AI Studio; it stays in the agent's environment and
is never printed or logged) and optionally `PROVIDER_MODEL` (default `gemini-3.5-flash-lite`). The free tier lets Google
use what you send to improve its products: use it for synthetic invoices only.
For browser and workflow tests only, `EXTRACTION_FAKE_MARKERS=1` lets a PDF comment line (`% fake:hostile`, `% fake:negative`,
`% fake:zero`, `% fake:no_vendor`, `% fake:no_total`, `% fake:no_currency`, `% fake:unavailable`, `% fake:quota`) steer the fake
provider. It is off unless set to exactly `1`: an uploaded file is
attacker-controlled, so a marker must never choose a code path in a real deployment.
Never commit the secret.

As a container: `Dockerfile`, started by `deploy/compose.yaml` (spec 006).

## Try it with Postman
Import `docs/postman/approval-desk.postman_collection.json`. It has two requests, health and extract, and
`sample-invoice.png` next to it is the file to send (a tiny blank image: with the `fake` provider the answer is the same
for any file). Start the service as above, then set the collection variable `agentToken` to your `AGENT_SERVICE_TOKEN` as
a **current value**, which Postman does not export. When the contract changes, change the collection in the same pull
request: `tests/test_postman.py` sends its requests and fails when they no longer fit.

## Checks (the same as CI)
```bash
ruff check . && ruff format --check . && mypy && pytest
```

## Dependencies (why each one)
`fastapi`, `uvicorn`, `python-multipart` (the web framework and multipart parsing), `pydantic` (the strict answer
shape), `pillow` (read an image's size from its header, without decoding it), `pypdf` (count a PDF's pages, detect
encryption; pure Python). `httpx` (the Gemini adapter's HTTPS client, ADR 0006; also FastAPI's test client). Development: `pytest`, `ruff` (lint and format), `mypy` (types).
`requirements*.txt` are pinned with `uv pip compile` from the `*.in` files; to update: edit the `.in` file and run
`uv pip compile requirements.in --python-version 3.12 --universal -o requirements.txt` (same for the dev file).

## Evaluation (spec 003 T6)
`agent_eval/` holds 20 synthetic, labelled invoices (text PDFs in several languages, a credit note, two totals, an
ambiguous date, a letter that is not an invoice, an injection attempt, a clean scan, a noisy scan, two photo-like
JPEGs), the scoring, and recordings of a provider's raw answers. Every company and amount is invented.
```bash
python -m agent_eval.run --check                       # CI: replay the recorded answers, fail below agent_eval/floor.json
python -m agent_eval.run --recording NAME --report ../../docs/specs/003-invoice-extraction/eval.md
# Manual, against a real model (needs its key; spends its free quota; synthetic invoices only):
export EXTRACTION_PROVIDER=gemini PROVIDER_API_KEY=...        # never commit the key
python -m agent_eval.run --live --record gemini                # about 20 calls, 5 s apart; nothing is saved if one fails
python -m agent_eval.run --recording gemini --set-floor --report ../../docs/specs/003-invoice-extraction/eval.md
```
Replaying runs the recorded text through the real parsing, cleaning and plausibility code, so CI catches a regression
there, not a change in a model. A recording made with another prompt version is refused. The floor is a set of counts
(correct per field, and the most refused, confidently wrong and invented answers allowed): raise it on purpose after a
better run, never lower it to get CI green. The report `docs/specs/003-invoice-extraction/eval.md` is generated, and a
test fails when the committed file differs from what the code produces.
