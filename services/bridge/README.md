# Bridge service

Connects the database to the workflow engine (spec 004, ADR 0007). The web app only writes rows; this service carries them
to Temporal and does the workflow's steps. It is the one long-running program that holds the Supabase service-role key.

**State: task T10.** An upload queues its run. A run is started, read, checked by the rules, and approved automatically or by a person, or rejected.
A person who does not answer is reminded (by email too, if that is set up), then the invoice is overdue, then expired, never approved.
A run that cannot go on is undone and needs attention.

| File | What it does |
|---|---|
| `src/config.ts` | The settings. The only file that reads the environment. |
| `src/db.ts` | The only file that uses the key. Calls the 17 `wf_*` functions on its list, fetches one invoice file by its ids, refuses anything else. |
| `src/relay.ts` | Outbox to engine: claim, deliver, mark. A crash in between means a second, harmless delivery. |
| `src/engine.ts`, `src/temporal.ts` | What the relay needs from an engine, and Temporal doing it. |
| `src/workflows/` | The workflow: only order and waiting. Runs in Temporal's sandbox. |
| `src/worker.ts`, `src/main.ts` | Runs the workflow, the steps, the relay and the reconciler together. |
| `src/activities.ts` | The workflow's steps, as functions that take ids only. |
| `src/agent.ts`, `src/answer.ts` | Calls the agent service and checks its answer. |
| `src/reconcile.ts` | Finds runs whose workflow is gone: starts it again, or ends the run if the workflow was stopped. |
| `src/reminders.ts` | Emails the people who may decide, once per task and person (spec 004 rule 25). |
| `src/mail.ts` | Sends one email. The only file that knows the provider. |
| `src/waiting.ts` | A pause that can be cut short, and a time limit. |
| `src/ping.ts` | Tells an outside monitor that the bridge works. |
| `src/heartbeat.ts`, `src/healthcheck.ts` | Files that say how the relay is doing, and the container's health check that reads them. It ends a bridge that hangs. |

## Rules
- Nothing is logged: no bodies, no invoice text, no keys. It says when it starts, runs and stops, and when email reminders stop or start working, with numbers only. It names settings, never values.
- The engine keeps everything a step is given or answers. So steps take ids and answer ids, numbers of seconds and fixed words.
- No inbound port. The worker calls the steps directly.
- A new database function needs its name and the shape of its answer in `src/db.ts`, and in the test of that list.
- Every step can be repeated. A step throws only a `StepError`: a fixed word, and whether trying again can help.

## Settings
| Name | Meaning |
|---|---|
| `SUPABASE_URL` | The project's address |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret. Locally: `npx supabase status -o json` |
| `AGENT_SERVICE_URL`, `AGENT_SERVICE_TOKEN` | The agent service and its shared secret (at least 32 characters) |
| `TEMPORAL_ADDRESS` | Host and port, for example `127.0.0.1:7233`. Keep it on a private network |
| `TEMPORAL_NAMESPACE` | Default `default` |
| `BRIDGE_POLL_MS` | How often to look for work, 100 to 60000. Default 1000 |
| `BRIDGE_WORKFLOW_BUNDLE` | The prepared workflow code. The image makes it and sets this. Leave it out otherwise: after a change to the workflow an old file would run |
| `BRIDGE_RECONCILE_MS` | How often to look for runs without a workflow, 100 to 3600000. Default 300000 (5 minutes) |
| `BRIDGE_PING_URL` | Optional. Called about once a minute while the bridge works, so an outside monitor can email you when it stops. A free check at healthchecks.io does this. Treat the address as a secret |
| `BRIDGE_MAIL_API_KEY` | Optional, secret. Brevo's API key. Without it, and the next two, no reminders are sent |
| `BRIDGE_MAIL_FROM` | The sender's address, verified at Brevo |
| `BRIDGE_APP_URL` | The web app's address, for the link in the email |
| `BRIDGE_MAIL_DAILY_CAP` | Most reminders per UTC day, 1 to 100000. Default 200; Brevo's free plan allows 300 emails a day |
| `BRIDGE_HEARTBEAT_DIR` | Optional absolute path, used in the container. The bridge touches `alive` there at its start and after every round, and `ready` after a good one. `node src/healthcheck.ts <folder>` reads them (spec 006 rule 17) |
| `WORKFLOW_TIME_SCALE` | For tests and demos: 0.01 makes the workflow's waits 100 times shorter. Refused when `NODE_ENV` is `production` |

## Switch on email reminders
1. Make a free account at brevo.com. Under **Senders**, add and verify the address the emails come from. Your own domain is better: emails from a
   Gmail address are sent under an address of Brevo's.
2. Make an API key and set the three settings above. Restart the bridge. The first round also
   reminds people of everything that is due soon or overdue already: one email per person and organization, within the daily limit.
   If the bridge says that the provider refused emails, check the key and the sender. Who was refused three times in a day is
   tried again a day later.
3. Under **Settings**, **Automations**, **Transactional emails**, **Tracking**, switch on anonymous tracking. It cannot be switched off per email.
4. For real customers, accept Brevo's data processing agreement and name Brevo in your privacy notice. It gets the address, the organization's name and a number.

## Work on it
Node 22.18 or newer (it runs TypeScript directly, there is no build). In this folder:

```
npm ci
npm run lint
npm run typecheck
npm test
```

The integration tests use the real database functions and storage, a Temporal server and the agent service with its fake
provider. They start the last two themselves. Needed: the local stack (`npm run db:start` in the repository's root), the
[Temporal CLI](https://github.com/temporalio/cli/releases) 1.11 on the PATH, and the agent's virtualenv
(`services/agents/README.md`). Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for that terminal only, then run
`npm run test:integration` (about five minutes). They refuse any address that is not this computer. They also take any other work
waiting in the local outbox, and end or restart any other open run in the local database.

To run it by hand: `temporal server start-dev`, start the agent service, set the settings above, `npm start`. Ctrl+C stops it
after the work in hand. It reads no `.env` file: set the settings in that terminal. Every upload in the
app then moves by itself. All commands together: `docs/dev-setup.md`, "The whole approval path".

## Dependencies
`@temporalio/client`, `worker`, `workflow` and `activity` (MIT): the engine chosen in ADR 0003. `@supabase/supabase-js` and
`zod`, as in the web app.
