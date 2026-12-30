# Bridge service

Connects the database to the workflow engine (spec 004, ADR 0007). The web app only writes rows; this service carries them
to Temporal and does the workflow's steps. It is the one long-running program that holds the Supabase service-role key.

**State: task T4.** Everything except the engine: Temporal and the workflow itself come with task T5, so there is
nothing to start yet.

| File | What it does |
|---|---|
| `src/config.ts` | The settings. The only file that reads the environment. |
| `src/db.ts` | The only file that uses the key. Calls the 14 `wf_*` functions on its list, fetches one invoice file by its ids, refuses anything else. |
| `src/relay.ts` | Outbox to engine: claim, deliver, mark. A crash in between means a second, harmless delivery. |
| `src/engine.ts` | What the relay needs from an engine. Tests use a fake; T5 adds Temporal. |
| `src/activities.ts` | The workflow's steps, as functions that take ids only. |
| `src/agent.ts`, `src/answer.ts` | Calls the agent service and checks its answer. Copies of the web app's until T10. |
| `src/reconcile.ts` | Placeholder until T7. |

## Rules
- Nothing is logged: no bodies, no invoice text, no keys. `npm run check-settings` prints names, never values.
- No inbound port. The worker calls the steps directly.
- A new database function needs its name and the shape of its answer in `src/db.ts`, and in the test of that list.
- Every step can be repeated. A step throws only a `StepError`: a fixed word, and whether trying again can help.

## Settings
| Name | Meaning |
|---|---|
| `SUPABASE_URL` | The project's address |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret. Locally: `npx supabase status -o json` |
| `AGENT_SERVICE_URL`, `AGENT_SERVICE_TOKEN` | The agent service and its shared secret (at least 32 characters) |
| `BRIDGE_POLL_MS` | How often to look for work, 100 to 60000. Default 1000 |

## Work on it
Node 22.18 or newer (it runs TypeScript directly, there is no build). In this folder:

```
npm ci
npm run lint
npm run typecheck
npm test
```

The integration tests use the real database functions and storage. Start the local stack (`npm run db:start` in the
repository's root), set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for that terminal only, then run
`npm run test:integration`. They refuse any address that is not this computer. They also take any other work waiting in the
local outbox and hand it to a fake engine.
