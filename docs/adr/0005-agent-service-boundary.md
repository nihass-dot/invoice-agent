# ADR 0005: The agent service is a stateless, tool-less function behind a shared secret

- Status: accepted (spec 003 reviewed 2026-12-22)
- Date: 2026-12-22

## Context
Spec 003 adds the first AI agent. Invoices are untrusted input (constitution 6), the model provider is a paid or
quota-limited third party, and later the same agent will be called from a Temporal workflow (ADR 0003). We need a
boundary that is safe now and does not change when the caller changes.

## Options considered
1. **Agent inside the Next.js app:** simplest, but puts the provider key in the web runtime, couples the agent to
   one language and request limits, and cannot be reused by a workflow worker cleanly.
2. **Python FastAPI service with database or storage access:** convenient, but a prompt-injected model or a bug
   would sit next to tenant data and keys.
3. **Python FastAPI service that only turns bytes into JSON:** no database, no Supabase keys, no tools, one
   shared secret to call it. The caller validates the answer and writes it.

## Decision
Option 3. The agent service receives the file bytes and the expected hash, re-checks them, calls the provider,
validates the answer against a strict schema and returns JSON. The web app, acting as the user, sends the bytes,
validates the answer again with Zod, and records it through membership-checking database functions.
The call is made through one function, so spec 004 can move it into a workflow activity without changing the
contract. For spec 003 only, the call runs inside one bounded request (45 seconds) started by a button. This is a
deliberate, temporary exception to "slow work lives in workflows" (constitution 4) and is removed in spec 004.

## Consequences
- A compromised or misled model can produce only a wrong JSON answer; it cannot reach tenant data.
- The provider key exists in exactly one place (the agent's environment).
- Two layers validate the answer (Python and Zod), by design.
- A result recorded by the web app is only as trustworthy as the member who triggered it (they can call the recording
  function directly). Nothing in spec 003 acts on results; spec 004 needs a trusted recorder before any automatic decision.
- Request size is bounded by the 4 MiB file limit; larger files would need the signed-link variant and an SSRF
  allowlist, which is a new decision.
- New dependencies (a Python toolchain in CI, FastAPI, a PDF/image library, the provider SDK) are noted in the plan
  and need a CI job; none is added until its task.
