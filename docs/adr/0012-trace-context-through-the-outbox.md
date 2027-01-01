# ADR 0012: Trace context travels in the outbox row, and the bridge makes its own spans

- Status: proposed
- Date: 2027-01-01

## Context
Spec 005 wants one trace from an upload to the saved reading. Two places make that hard.

1. **The outbox.** The web app does not call the bridge. It writes a row, and the bridge picks it up later (ADR 0007). Tracing
   tools pass their context in HTTP headers, and here there is no HTTP request between the two.
2. **The wait.** A workflow can wait for a person for days. Temporal has a tracing package for TypeScript. Its source (version
   1.28.0) puts one span around the whole workflow, so that span lasts as long as the approval.

## Options considered

**Crossing the outbox**
1. **Use the run's id as the trace id.** It has the right length and needs no column. But the web request has its own trace
   before the run exists, so the upload would not be in the trace.
2. **A new parameter on each database function that queues work.** Clear, but it changes the signature of three reviewed
   functions, and the services would have to pass it along.
3. **A header on the database call and a column with a default.** The column's default calls one small function that reads the header,
   checks it and returns it or null. No existing function changes.

**Spans in the workflow**
1. **Temporal's package** `@temporalio/interceptors-opentelemetry-v2`. Ready-made. But it has the long span above, its README calls
   it experimental, it also passes `baggage` on, and it copies error messages into spans.
2. **Our own spans around each step.** The bridge already wraps every step in one place (`guarded` in `worker.ts`). The workflow
   makes no span. It only hands the trace text to its steps.
3. **No trace past the outbox**, only ids to search for. Simplest, but it misses the target in `docs/architecture.md`.

## Decision
Option 3 for the outbox and option 2 for the workflow (both recommended).

- The header has our own name, `x-approval-trace`, because a gateway on the way may rewrite the standard `traceparent`.
- The workflow's input, its signals and its steps' arguments get one optional field with the trace text. It is ids only, so the
  rule that the engine is told nothing else still holds.
- After a wait, the steps use the trace of whatever ended the wait, with a link to the upload's trace. A repeated reading runs beside
  the wait and has its own trace, so the text is passed as an argument and not kept in one shared variable.

## Consequences
- No span is open during a wait. A restart in the middle of an approval loses at most the spans not sent yet.
- The value comes from a member and is untrusted. The database and the bridge both check it, and nothing is ever decided by it.
- Trace ids are kept in Temporal's history and in the outbox. They are random and say nothing by themselves.
- Steps get a new argument field. Temporal should accept that for workflows already waiting, because the order of steps stays the same.
  This was not tried: spec 005 T5 must replay a history recorded before the change.
- We write and test about one file of tracing code per program, where a package would do more by itself.
- Not tried: whether hosted Supabase passes the header on. If it does not, the trace starts at the bridge, and option 2 is the fallback.
- Look again when Temporal's package is no longer experimental and can leave out the long span.
