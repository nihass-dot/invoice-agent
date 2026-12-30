# ADR 0007: A small trusted bridge connects the database to the workflow engine

- Status: accepted (2026-12-23); confirmed and revised after the T1 spike on 2026-12-30
- Date: 2026-12-23

## Context
Spec 004 adds durable approval workflows (ADR 0003). Three problems follow.

1. The web app (Next.js, possibly on Vercel) must start workflows and send signals, but Temporal runs in a cluster the
   app should not need network access to, and the app must not hold privileged keys.
2. An automatic decision must not rest on a result a member could have written themselves (spec 003, "Known and
   accepted"). Something other than a signed-in user must record extraction results and the consequences of decisions.
3. Writing a row and then telling the engine about it is two writes; a crash between them loses or duplicates work.

## Options considered
1. **The web app uses the Temporal client directly.** Fewest parts, but the app needs network access and credentials for
   the engine, a crash between "row written" and "workflow started" is real, and the app becomes privileged.
2. **Workflow steps write to Postgres directly through its own database role.** Narrowest privileges, but Zigflow steps
   are HTTP calls, and reading an invoice file needs the Storage API, which a plain database role cannot call.
3. **A small bridge service**: the app writes rows (as the user) including an **outbox**; the bridge relays outbox rows
   to Temporal with deterministic ids and exposes a few HTTP endpoints the workflow calls. The bridge is the only holder
   of the Supabase service-role key and the agent's secret.

## Decision
Option 3 (recommended). Details:
- The decision itself is recorded by the approver's own database call (role, uploader and "first decision wins" rules
  enforced by the database). The workflow reacts to it; a signal never creates a decision.
- Rules (`rules.v1`) run inside Postgres from stored facts, so the worker cannot supply their inputs.
- The bridge calls only allowlisted `wf_*` functions and downloads one invoice file by id after reading its row. The
  database cannot narrow the service role, so the allowlist is code plus tests: a wrapper rejects any other name, and
  guardrails check that the key name appears only under `services/bridge/`.
- The bridge is internal only (no public route), logs no bodies, and
  holds the agent URL and secret (they left the web app in T10).
- The web app needs no Temporal address and no bridge address.

## Consequences
- One more service to run, test and secure; it is the first component able to act without a signed-in user. Constitution 2
  allows the service-role key "only in trusted backend jobs", which this is.
- The web app stays unprivileged and unaware of the engine; an engine outage never fails an upload (outbox).
- Spec 003's interim 45-second request ended in T10, as ADR 0005 promised.
- **Revised after the spike (ADR 0003):** `approve-invoice` is written with the Temporal TypeScript SDK and its worker runs
  inside the bridge. The steps are ordinary functions there (activities), so the bridge needs no HTTP activity
  endpoints and no activity secret, and has no inbound port except a health check. Tables, `wf_*` functions, the
  outbox and the allowlist do not change. If a Zigflow workflow is added later, it needs those endpoints, and a secret
  that does not end up in the workflow history.
- The relay sends signals to the workflow's own id and treats "already started" as delivered.
- A later hardening step could replace the service role with a dedicated database role plus short-lived storage links, if
  the file download is first moved behind a database-signed link. Not needed now.
