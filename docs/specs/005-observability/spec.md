# 005 Observability (one trace per invoice event, nothing private in it)

- Status: draft
- Owner: nihass-dot
- Related ADRs: 0003 (Temporal), 0005 (agent boundary), 0007 (bridge), 0012 (trace context through the outbox, proposed), 0013 (web app hosting), 0014 (Coolify and Compose)
- Depends on: spec 004 (implemented). Spec 006 (deployment) runs the collector on the server.

## Goal
An upload now passes through four programs: the web app, the bridge, Temporal and the agent. When an invoice is slow or
stuck, nobody can see where. This spec makes the path visible: every step is a **span** (a named piece of work with a start and
an end), and the spans of one event form a **trace**. The people who run Approval Desk look at them in Grafana Cloud, on its
free plan. Telemetry leaves our machines and goes to another company, so the spec first fixes what may be in it. It may hold
ids, fixed words and numbers, and never what an invoice or a person says.

## User stories
- As the operator, I enter an invoice's id and see every step it went through, how long each took and which one failed.
- As the operator, I see errors that the app today turns into a friendly message and then forgets.
- As a customer, nothing from my invoices, and no name or address, reaches the telemetry provider.
- As a user, I never notice telemetry: if it is down, everything still works, at the same speed.
- As a new developer, I see traces on my own computer with a few commands and no account.

## Rules and behavior

### One trace per event
1. **The upload's trace.** One trace holds: the request, the upload action, its database and file calls, the bridge's delivery, the
   workflow's first steps, the call to the agent, the agent's own work, and the database calls that save the result. It ends
   when the invoice is approved by the rules or a person is asked.
2. **Waiting is never a span.** A person may take 48 hours, and a task can stay open for three times the organization's SLA (up to
   21 days). No span stays open while the workflow waits for a person, a timer or a retry. A span lasts as long as one
   request, one delivery or one try of one step.
3. **What happens after a wait is a new trace**, joined to the first by a span link (a pointer to another trace) and by the
   same `app.invoice_id`:

   | Event | Trace | Link to the upload's trace |
   |---|---|---|
   | A person decides | starts at the decision action; holds the signal's delivery and the steps that carry the decision out | on each workflow step |
   | Somebody asks for another reading | starts at that action; holds the delivery and the reading | on each workflow step |
   | A deadline passes (due soon, overdue, expired) | its own short trace: the step that deadline causes | on each workflow step |
   | An invoice is reopened (no screen for it yet) | starts at that action and is the new run's first trace | none; the same `app.invoice_id` |
   | The reconciler ends or restarts a run | its own short trace | none; the same `app.run_id` |
   | A run started before this feature | new traces from its next step on | none |

4. **Spans.** The names are a fixed list. Any other name is sent as `other`.

   | Where | Span | Covers |
   |---|---|---|
   | Web | `<METHOD> <route>`, such as `POST /[orgSlug]/invoices` | the whole request (Next.js makes it). The route is the pattern, never the real path |
   | Web | the Next.js span types, such as `AppRender.getBodyResult` | Next.js's own steps, named by their type only |
   | Web | `action.upload`, `action.decide`, `action.request_reading` | one server action. Reopening has no screen yet; its action will be `action.reopen` |
   | Web and bridge | `db.call` | one database function call, with the function's name. This is the "database write" in the trace: what Postgres does inside it is not split up |
   | Web and bridge | `storage.call` | one file operation: `upload`, `download`, `sign` or `remove` |
   | Bridge | `outbox.deliver` | one try to start or signal a workflow |
   | Bridge | `step.<name>`, such as `step.readInvoice` | one try of one workflow step (a Temporal activity) |
   | Bridge | `agent.call` | the HTTP request to the agent |
   | Agent | `agent.extract` | the request, from after the secret was checked |
   | Agent | `agent.inspect`, `agent.provider` | checking the file; the call to the model |

5. **Not traced:** empty rounds of the relay (one per second) and of the reconciler, health checks, and refused calls to the
   agent without the right secret.

### How the trace crosses each border
6. What crosses is one short text in the W3C `traceparent` form: `00-<trace id>-<span id>-<00 or 01>`. Nothing else crosses: no
   `tracestate` and no `baggage`.

   | From → to | Carried in |
   |---|---|
   | Web action → outbox row | a request header on the database call. The database copies it into the row's new column `trace_parent` |
   | Outbox row → bridge | `wf_claim_outbox` returns the column |
   | Bridge → workflow | the workflow's input, and the signal's payload |
   | Workflow → step | an optional field next to the step's ids |
   | Bridge → agent | the HTTP header `traceparent` |

7. **It is untrusted input.** A member can call the database directly and send any text. Everyone who reads the value checks it: exactly
   55 characters, lower-case hex, version `00`, flag `00` or `01`, ids not all zero. Anything else counts as absent: a new trace
   starts and the work goes on. The value never decides anything and is never shown on a page. The worst a false value can do is put
   somebody's own spans into the wrong trace.
8. **The web app ignores trace headers from the internet.** Each request starts a new trace.

### What may be recorded
9. **Allowlist.** Only these fields leave a program. A value of another form is left out, and `app.dropped_fields` counts how many
   were left out.

   | Field | Form |
   |---|---|
   | `app.org_id`, `app.invoice_id`, `app.run_id`, `app.task_id`, `app.extraction_id`, `app.decision_id`, `app.outbox_id` | a UUID |
   | `app.outcome` | `ok`, `refused` (a rule said no) or `error` |
   | `app.error_code` | a fixed code: lower-case letters and `_`, at most 50 |
   | `app.operation` | a fixed word from a list |
   | `app.attempt`, `app.dropped_fields` | a whole number |
   | `db.function` | the name of a database function we call |
   | `http.method`, `http.route`, `http.status_code` | a method; one of the app's own route patterns; a number |
   | `next.span_type` | a type from Next.js's documented list |
   | `app.provider`, `app.model`, `app.prompt_version` | from the agent's settings; letters, digits, `.`, `_`, `-`, at most 80 |
   | `app.input_tokens`, `app.output_tokens`, `app.used_vision` | numbers; true or false |
   | `service.name`, `service.version`, `deployment.environment.name` | fixed when the program starts |

   A span also has its name, times, kind, ids, links (two ids, nothing more) and a status without text.
10. **Denylist.** Never recorded, in any field, name, status, event or log line:
    - **The invoice:** file bytes, file name, file hash, storage path; vendor, invoice number, dates, currency, total, tax; the
      confidence values and problems of a reading; any text read from the file.
    - **The model:** the prompt as sent, and the model's answer.
    - **People and organizations:** email addresses, names, user ids, IP addresses, browser names (user agents), an organization's name
      or its slug.
    - **What people type:** rejection and approval reasons, form fields, amounts in the settings.
    - **Secrets:** access and refresh tokens, sign-in codes, invitation tokens, idempotency keys, cookies, `Authorization` headers,
      signed URLs, the service-role key, the publishable key, the agent's secret, the model provider's key, `REDIS_URL`, the Grafana token.
    - **Whole things that may hold one of these:** real URLs and paths, query strings, request and response headers and bodies, the
      arguments and results of database functions, SQL, error messages and stack traces.
11. **Filtered twice.** Each program filters right before sending, so nothing private crosses the network. This also covers spans we did
    not write: Next.js puts the real path on its request span, and ours contain an organization's slug or an invitation token.
    The collector applies the same list again. Span events are not sent at all, because recorded exceptions live there.
12. **Errors that were swallowed.** Where an action catches an error and shows a message, its span gets `app.outcome` and a fixed
    `app.error_code`. The error's own text stays out. A line written by `logEvent` during a traced request also gets its `trace_id`.

### It must not get in the way
13. **Telemetry never breaks or slows the work.** With the collector missing, slow or answering nonsense, every action, step and
    reading gives the same result. Sending happens in the background. At most 2,048 spans wait in memory; more are thrown away. One
    send may take 2 seconds, and a program that stops waits at most 3 seconds to send the rest. If our telemetry code fails,
    that failure is swallowed, and the real work runs exactly once.
14. **Off unless configured.** Without `TELEMETRY_URL`, nothing is recorded or sent. That is the default on a developer's computer and in
    tests.
15. **Only the collector knows Grafana.** The web app, the bridge and the agent send to the collector without a secret, on the private
    network. The Grafana address and token are given to the collector only.
16. **Sampling.** `TELEMETRY_SAMPLE_RATIO` (0 to 1, default 1) is the part of all traces that is kept. Every program computes the choice from the
    trace id, so they all agree and the flag in rule 6 is not trusted.
17. **Who can see it.** Telemetry holds ids of all organizations together, so only the operators of Approval Desk may see it. Customers get no
    access. Their view of an invoice's history is the timeline (spec 004).

### Free plan
18. We use Grafana Cloud Free. Limits read on **2027-01-01**. Read them again before switching on (T8).

    | Limit | Value | Source |
    |---|---|---|
    | Traces | 50 GB received per month | https://grafana.com/pricing/ |
    | Logs | 50 GB received per month | https://grafana.com/pricing/ |
    | Metrics | 10,000 active series per month | https://grafana.com/pricing/ |
    | How long data is kept | 14 days | https://grafana.com/pricing/ |
    | People who can look | 3 active users per month | https://grafana.com/pricing/ |
    | Price | $0, no credit card | https://grafana.com/pricing/ |
    | Speed for traces | 500,000 bytes per second; more is thrown away (a default, not marked as a Free limit) | https://grafana.com/docs/grafana-cloud/platform/pricing-and-usage/usage-limits.md |
    | Size of one trace | 5,000,000 bytes (a default; the page does not name a plan) | https://grafana.com/docs/grafana-cloud/observe-and-act/send-data/traces/troubleshoot.md |

    Not clear from these pages:
    - **What happens over the monthly limit.** The pricing page does not say. A Grafana employee wrote on 2023-10-02 that the rest of the
      month is thrown away and that the Free plan is never billed
      (https://community.grafana.com/t/what-happens-when-my-usage-exceed-the-free-plan-limitations/102795). That is an old forum
      answer, not a promise.
    - **How long traces are kept.** The usage page gives 30 days as a default, the pricing page 14 for Free. We plan with 14.

## Edge cases
- The engine is down for a day: the run's start is delivered late, and its spans join the upload's trace then.
- Work is delivered twice: two `outbox.deliver` spans in one trace. The workflow still runs once (spec 004).
- A step is tried many times during an outage: one short span per try, with `app.attempt`.
- A decision's signal is lost, or a workflow is started again: the next steps start a new trace, and `app.invoice_id` still finds them.
- An approval takes longer than 14 days: the upload's trace is gone when it ends, and the link leads nowhere. The timeline is the lasting record.
- The monthly limit is reached: traces stop until the next month. The product does not notice.
- Somebody puts an email address where an id belongs: the form does not match, so the value is left out.
- An organization is deleted: its random ids stay in Grafana until they are 14 days old.

## Acceptance criteria
1. Given an upload with everything running, then the web app's, the bridge's and the agent's spans of rule 4 are in **one** trace, each with the right parent.
2. Given a task waiting for a person, then no span is open. Given the decision, then its steps are in the decision's trace with a link to the
   upload's trace. The same holds for another reading and for a deadline.
3. Given a wrong, too long, all-zero or missing `trace_parent` at any border of rule 6, then the work succeeds and a new trace starts.
   Given a `traceparent` from a browser, then the web app does not use it.
4. Given a flow in which every item of rule 10 that can occur holds a known marker text, then no marker is in the bytes the programs send, before the
   collector has filtered anything.
5. Given a field that is not on the allowlist, or an allowed field with a value of the wrong form, then it is not sent. Given a program that
   fails to filter, then the collector removes it.
6. Given the lists in the web app, the bridge, the agent and the collector, then all four are equal, and CI fails when one differs.
7. Given a collector that is missing, hangs or answers with errors, then uploads, decisions, steps and readings give the same results, no request waits
   for it, memory stays bounded and each program stops in time.
8. Given no `TELEMETRY_URL`, then nothing is sent and no exporter is made. The build passes without environment variables.
9. Given an error that an action swallows, then its span has `app.outcome` and a fixed `app.error_code`, and the log line has the `trace_id`.
10. Given empty rounds of the relay and the reconciler, health checks and refused calls to the agent, then no span is made.
11. Given a new developer with Docker, when they follow the local steps, then the smoke test passes, and CI runs the same test.
12. Given a sample ratio, then all programs make the same choice for the same trace id, whatever the flag says.
13. Given the repository, then the Grafana address and token are named only in the collector's files, and no workflow step gets them.
14. Given approvals that waited while this feature was deployed, then they finish normally.

## Out of scope
- Code, a Grafana account or its token: this spec is a document, and the tasks do the work.
- Metrics, and sending log files to Grafana. Logs stay JSON lines on stderr. Both can come later under the same allowlist.
- Alerts and finished dashboards. T8 writes down searches only. Spec 006 asks for a warning when the disk is full: that needs metrics, so it
  is a later task (open question 3).
- Tracing in the browser, inside Postgres or inside Temporal itself; the cleanup job (spec 007); usage data about people.

## Open questions
Each has a recommended answer, to be confirmed in the review.
1. **Is an organization's id allowed?** Recommended: yes. It is random, and without it we cannot see that one customer has trouble. User ids: no.
2. **Traces only at first?** Recommended: yes. They answer "where is this invoice stuck".
3. **Who warns when the machine's disk is full (spec 006)?** Recommended: a small metrics task after this spec. The collector can measure the disk.
4. **Which Grafana region?** Recommended: the one nearest to the Supabase project. It is chosen with the account and decides where the data is kept.
5. **Our own small spans instead of Temporal's tracing package?** Recommended: yes (ADR 0012).
