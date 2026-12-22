# Agent service

A small FastAPI service that reads an invoice file and returns extracted fields as JSON (spec 003, ADR 0005).
It is stateless and has **no** database client, no Supabase key and no tools. The web app sends it the file bytes
and records the answer itself.

## Contract (T2)
- `GET /healthz`: `{"status": "ok"}`, no secret needed.
- `POST /v1/extract-invoice`, header `Authorization: Bearer <AGENT_SERVICE_TOKEN>`, multipart form:
  `file` (the bytes), `expected_sha256` (64 lowercase hex), `expected_content_type`
  (`application/pdf`, `image/png` or `image/jpeg`), `request_id` (8 to 64 of `A-Za-z0-9-`, echoed as `X-Request-Id`).
- Success: `200` with `{fields, confidence, overall_confidence, problems, provenance}` (see `agent_service/models.py`), headers `X-Request-Id` (echoed) and `Cache-Control: no-store`.
- Every failure, including the framework's own (unknown path, wrong method, broken multipart body), is `{"error": {"code", "detail"}}`. `detail` is a short fixed word, never text from the file or the model.
- An answer is accepted only if the database could store it: text without control or direction-changing characters, amounts within 10^15, counts within 32-bit range, problems at most 1000 characters together.

| Status | code | Meaning |
|---|---|---|
| 401 | `unauthorized` | missing or wrong secret (checked before the body is read) |
| 400, 422 | `bad_request` | a malformed request (`detail` lists field names only) |
| 404, 405 | `bad_request` | unknown path (`not_found`) or wrong method (`method_not_allowed`), after authentication |
| 413, 422 | `file_refused` | empty, too large (over 4 MiB), too many pages (over 10), too many pixels (over 25 MP), unreadable, or an encrypted PDF (even one that opens without a password: decrypting would need an extra dependency) |
| 422 | `file_mismatch` | the bytes are not the declared type (`detail: type`) or hash (`detail: hash`) |
| 502 | `invalid_answer` | the provider's answer did not match the strict shape |
| 503, 429 | `provider_unavailable`, `provider_quota` | the model provider could not answer |
| 500 | `internal_error` | anything unexpected (no internals are returned) |

The codes after `bad_request` are the ones the database stores for a failed run.

## Run it locally
Needs Python 3.12 or newer.

```bash
cd services/agents
python3 -m venv .venv && . .venv/bin/activate        # or: uv venv && . .venv/bin/activate
pip install -r requirements-dev.txt                   # or: uv pip install -r requirements-dev.txt
export AGENT_SERVICE_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"   # at least 32 characters
uvicorn --factory agent_service.main:create_app --port 8001
```
`EXTRACTION_PROVIDER` defaults to `fake` (a deterministic answer, no model, no network). A real provider arrives in T6.
Never commit the secret.

## Checks (the same as CI)
```bash
ruff check . && ruff format --check . && mypy && pytest
```

## Dependencies (why each one)
`fastapi`, `uvicorn`, `python-multipart` (the web framework and multipart parsing), `pydantic` (the strict answer
shape), `pillow` (read an image's size from its header, without decoding it), `pypdf` (count a PDF's pages, detect
encryption; pure Python). Development: `pytest`, `httpx` (test client), `ruff` (lint and format), `mypy` (types).
`requirements*.txt` are pinned with `uv pip compile` from the `*.in` files; to update: edit the `.in` file and run
`uv pip compile requirements.in --python-version 3.12 --universal -o requirements.txt` (same for the dev file).
