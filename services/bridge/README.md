# Bridge service

Connects the database to the workflow engine (spec 004, ADR 0007). The web app only writes rows; this service carries them
to Temporal and does the workflow's steps. It is the one long-running program that holds the Supabase service-role key.

**State: task T10.** An upload queues its run. A run is started, read, checked by the rules, and approved automatically or by a person, or rejected.
A person who does not answer is reminded, then the invoice is overdue, then expired, never approved.
A run that cannot go on is undone and needs attention.

| File | What it does |
|---|---|
| `src/config.ts` | The settings. The only file that reads the environment. |
| `src/db.ts` | The only file that uses the key. Calls the 15 `wf_*` functions on its list, fetches one invoice file by its ids, refuses anything else. |
| `src/relay.ts` | Outbox to engine: claim, deliver, mark. A crash in between means a second, harmless delivery. |
| `src/engine.ts`, `src/temporal.ts` | What the relay needs from an engine, and Temporal doing it. |
| `src/workflows/` | The workflow: only order and waiting. Runs in Temporal's sandbox. |
| `src/worker.ts`, `src/main.ts` | Runs the workflow, the steps, the relay and the reconciler together. |
| `src/activities.ts` | The workflow's steps, as functions that take ids only. |
| `src/agent.ts`, `src/answer.ts` | Calls the agent service and checks its answer. |
| `src/reconcile.ts` | Finds runs whose workflow is gone: starts it again, or ends the run if the workflow was stopped. |
| `src/waiting.ts` | A pause that can be cut short, and a time limit. |
| `src/ping.ts` | Tells an outside monitor that the bridge works. |
| `src/heartbeat.ts`, `src/healthcheck.ts` | Files that say how the relay is doing, and the container's health check that reads them. It ends a bridge that hangs. |

## Rules
- Nothing is logged: no bodies, no invoice text, no keys. It says when it starts, runs and stops, and names settings, never values.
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
| `BRIDGE_RECONCILE_MS` | How often to look for runs without a workflow, 100 to 3600000. Default 300000 (5 minutes) |
| `BRIDGE_PING_URL` | Optional. Called about once a minute while the bridge works, so an outside monitor can email you when it stops. A free check at healthchecks.io does this. Treat the address as a secret |
| `BRIDGE_HEARTBEAT_DIR` | Optional absolute path, used in the container. After every round the relay touches `alive` there, and `ready` after a good one. `node src/healthcheck.ts <folder>` reads them (spec 006 rule 17) |
| `WORKFLOW_TIME_SCALE` | For tests and demos: 0.01 makes the workflow's waits 100 times shorter. Refused when `NODE_ENV` is `production` |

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
