# ADR 0006: Google Gemini over plain HTTPS is the first real extraction provider

- Status: accepted (spec 003 T6, decided with the project owner on 2026-12-23)
- Date: 2026-12-23

## Context
Spec 003 reads invoices with a model behind the agent service (ADR 0005). Tests and CI use a fake provider. T6 needs
one real provider, on a free tier, that reads PDFs and images and can be told to answer with JSON only. The terms below
were read on 2026-12-23 from Google's own pages (the AI Studio documentation); quota numbers and model names change
often, so they are re-checked before any real use.

## Options considered
1. **Google Gemini API (free tier).** A key from AI Studio needs no card. It reads PDFs (as images and text) and
   images, and supports a JSON-only reply mode. Terms for the free ("unpaid") tier: Google may use prompts and answers
   to improve its products and human reviewers may read them; the page says not to send sensitive, confidential or
   personal information. In the EEA, Switzerland and the UK the paid-service data terms apply even to unpaid use. The
   paid tier does not use content for product improvement. The free quota is shown only in the user's own AI Studio
   account ("not guaranteed"); it resets at midnight Pacific time.
2. **Another provider** (a different free tier, or a paid one with no-training terms). Not evaluated here: the choice
   was made with the owner and the adapter is one small file behind `ExtractionProvider`, so a second provider is cheap.
3. **A local open model.** No data leaves the machine, but it needs a GPU or a slow CPU run, which is out of scope for
   the free-tier, k3d-on-a-laptop setup.

## Decision
Option 1, with these conditions:
- **Synthetic invoices only on the free tier.** The evaluation set is invented. Real customers' invoices must not be
  sent through a free key. Using it for real invoices needs the paid tier (no product-improvement use) and a new look at
  the terms; that is a deployment decision, not a code change.
- **Plain HTTPS, not the Google SDK.** One request and one response. This keeps the provider key, the file and every
  error in code we can read in one screen, maps every failure to the two provider codes ourselves, and adds one
  runtime dependency (`httpx`, already a development dependency; the web side has no provider dependency at all).
- **`generateContent` on the `v1beta` API**, key in the `x-goog-api-key` header (never in the address, which proxies and
  logs record), JSON-only reply mode, **no `tools`**, an output budget of 8192 tokens (a model that thinks first shares it with the thinking), `temperature` left at the model's default (as I recall, Google advises against lowering it on the newer models; not verified), a 35 s wall-clock deadline (the web app gives up at
  45 s), redirects refused, the response capped at 256 KiB, no retry.
- **Failure mapping.** 429 is `provider_quota`. Any other non-200 status, a timeout, a connection error, an oversized
  or non-JSON body is `provider_unavailable`. No text from an error body or exception is kept. A reply with no text
  (blocked, cut off) is an unusable answer (`invalid_answer`), not an outage.
- **Configuration.** `EXTRACTION_PROVIDER` has no default and must be named. `gemini` also needs `PROVIDER_API_KEY`
  (printable ASCII, at most 200 characters, never shown in a message, a repr or a log) and may set `PROVIDER_MODEL`
  (letters, digits, `.`, `-`, `_`; it becomes part of the request path). The default model is `gemini-3.5-flash-lite`,
  taken from the model list on the date above. The key exists only in the agent's environment.

## Consequences
- The adapter was written from Google's documentation and tested against a fake HTTP transport only: no key was
  available while writing it. The first `python -m agent_eval.run --live --record gemini` is its real test, and it may
  need small changes (a field name, the model id). Until it has run, `docs/specs/003-invoice-extraction/eval.md`
  describes the harness on the fake provider's recording, not a model's accuracy.
- The model list and prices change (the Flash prices were announced to double on 2027-01-01). Re-check before relying on
  the free tier.
- A prompt change is a new version file and needs a new recording: the evaluation refuses to replay a recording made with
  another prompt.
