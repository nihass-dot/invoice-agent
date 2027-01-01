# 006 Plan

## Approach
Plain Kubernetes files with one shared base and two small variants, `k3d` and `k3s`. Kustomize does this and is part of
`kubectl`, so there is no new tool. GitHub Actions builds the images; a hand-started workflow releases one SHA over SSH.
The same smoke script runs in both places. Key trade-off: one machine, one replica and a hand-started release are simple and
nearly free, but the site is down when the machine is, and each release pauses approvals for a moment.

The hosting choice is ADR 0013 (proposed). If the owner chooses a web host instead, the web parts of T1, T3, T6 and T7
change. The rest stays.

## Data
No table, no migration, no policy. New outside Supabase: one volume for Temporal's Postgres (start with 5 GB).

Order for schema changes, from this spec on (spec rule 22): a pull request that removes or renames something that the running
release uses must be split into two releases.

## Contracts
- **Web** `GET /healthz`: 200 `{"status":"ok"}`, `Cache-Control: no-store`. The handler reads the request before `getEnv()`, or it
  would be prerendered at build time. The path is added to `isPublicPath`. It calls neither Supabase nor Redis.
- **Web version:** the build gets `NEXT_DEPLOYMENT_ID=<sha>`. Next.js 16 then puts it in the page (`data-dpl-id`), and the smoke test
  reads it there. It also makes old open pages reload after a release.
- **Bridge:** `BRIDGE_HEARTBEAT_DIR` (optional path, read in `config.ts`). Not set: no files, as today. The relay reports each
  round through a callback; only `main.ts` or a new `heartbeat.ts` touches files.
- **Agent:** `AGENT_MAX_PER_MINUTE` (whole number, 1 to 600, default 30, read in `config.py`). 429,
  `{"error":{"code":"provider_quota","detail":"rate_limit"}}`. Counted after the token check and before the body is read.
- **Release script** `deploy/release.sh <sha>`, run on the machine. Starts agent, bridge and web in order; migrations run in the workflow, not here. Takes a 40-character SHA only.
- **Smoke script** `node deploy/smoke.ts --url <address> --sha <sha> [--full]`. `--full` writes data and refuses any address
  that is not this computer.

## Images
| Image | Base to start from | Notes |
|---|---|---|
| web | `node:22-slim`, build and run stages | `output: "standalone"` in `next.config.ts`, plus a copy of `.next/static`. There is no `public/` folder today. `HOSTNAME=0.0.0.0`. The build downloads Google fonts, so it needs the internet |
| agent | `python:3.13-slim` (as in CI) | `requirements.txt` only; copies `agent_service/` **with `prompts/*.md`**; not `agent_eval/` or `tests/`. One `uvicorn` process, because the limit counts in memory |
| bridge | `node:22-slim`, 22.18 or newer | Not Alpine: Temporal's SDK needs glibc. Slim needs `ca-certificates`. `npm ci --omit=dev --ignore-scripts`. Starts `node src/main.ts` directly, so that SIGTERM arrives. Set Node's memory limit to about 80% of the container's |

Source for the bridge notes: https://docs.temporal.io/develop/typescript/workers/run-worker-process (read 2027-01-01).

Where they are built:
- **Every pull request:** all three are built and checked in CI, not pushed.
- **`main`:** built again with the production `NEXT_PUBLIC_*` values (repository variables, they are not secret) and pushed to GHCR
  with the workflow's own `GITHUB_TOKEN` (`packages: write` for that job only).
- **Laptop:** `docker build`, then `k3d image import`. Web tag `<sha>-local`.
- **Platform:** the one of the chosen machine (open question 2).
- **Build context:** `.dockerignore` lets in only what is needed, and never `.env*`.

## Local: k3d
Needs Docker, k3d, kubectl, and `npm run db:start`. k3d runs real k3s, so network policies work there too.
1. `deploy/k3d/up.sh`: makes the cluster with host port 8080 on the ingress, builds and imports the images, makes throwaway secrets,
   applies the `k3d` variant and waits.
2. `node deploy/smoke.ts --url http://localhost:8080 --sha local --full`
3. `deploy/k3d/down.sh`: deletes the cluster and everything in it.

Differences from k3s: fake provider, no TLS, no registry, local Supabase, throwaway secrets, no SSH.

**To prove in T6:** the web image has one Supabase address, used by the pod and, for download links, by the browser. Inside a pod
`127.0.0.1` is the pod itself. k3d gives pods the name `host.k3d.internal` for the laptop; the browser needs
a line for that name in its hosts file. The local sign-in links must allow `http://localhost:8080`.

## Later: k3s
Once, by the operator, written down in `docs/dev-setup.md` or a runbook by T10:
1. Finish issue #22: hosted project, Site URL, redirect URLs, SMTP, `db push`.
2. Machine: updates on, SSH keys only, firewall as in spec rule 3, domain pointing to it.
3. Install k3s with a pinned version and `--secrets-encryption`.
4. Put the secrets file in place, run the secrets script.
5. Install the base parts: network policies, Temporal's Postgres, schema job, Temporal, its `default` namespace with 7 days, Redis, the
   collector if spec 005 is ready.
6. First release with the workflow, then the smoke test, then one invented invoice by hand.

TLS: the Traefik that comes with k3s can fetch certificates from Let's Encrypt itself, so no extra program. Its store needs a small volume.

Upgrading Temporal: one minor version at a time, schema job first, then the server
(https://docs.temporal.io/self-hosted-guide/small-deployment, read 2027-01-01). Never in the same release as our code.

## CI jobs
Existing job names stay as they are (the branch ruleset uses them).

| Job | When | Does | Secrets |
|---|---|---|---|
| `Images` | pull request, `main` | builds three images, checks them (criteria 3, 4); on `main` pushes them | none; `GITHUB_TOKEN` on `main` |
| `Dependency scan` | pull request, weekly | `npm audit` for the web app and the bridge, `pip-audit` for the agent; fails on high | none |
| `Deployment (k3d)` | pull request touching `deploy/`, an image, or a migration; `main` | local Supabase, k3d, the full smoke test, the network test | local throwaway values |
| `Approval workflow (Temporal)` (exists) | as today | also replays the saved histories of earlier versions | as today |
| `Release` (own workflow) | by hand, `main` only, one at a time | the steps of spec rule 21 | the GitHub environment `production` |

`Release` has two choices: the SHA, and "go back" (skips migrations). If there are new migrations it stops unless the operator
has ticked "backup made". Each secret goes only to the step that needs it, as in `cleanup.yml`. Third-party actions are
pinned by commit. Required reviewers on the environment would be good; whether the repository's GitHub plan offers them was not
checked.

## Guardrail tests that change on purpose
In `src/test/guardrails.test.ts`. Each change names one file and says why. Nobody writes a name in a clever way to get past a test.

| Test | Change |
|---|---|
| "keeps the provider key's name and the provider's address out of every code and config file outside the agent service" | allow `deploy/secrets.sh` only |
| "reads the service-role key only in the cleanup job, the bridge, their tests and the workflows that run them" | allow `deploy/secrets.sh` only |
| "opens no port" (bridge) | no change: the heartbeat is a file |
| "reads its environment, and names its secrets, only in config.ts" (bridge) | no change: the new setting is read there |
| "logs nothing: only the start command writes, ..." (bridge) | no change: the heartbeat file has no content |
| "gives the agent no database client, no Supabase key and no storage access" | no change; it will also check the agent's Dockerfile |
| "knows nothing of the agent service" and "is not imported by the web app, ..." | no change: the web app's manifest is checked by a new test |

Manifests take secrets as a whole, one Kubernetes secret per part, so they do not repeat the names. `deploy/secrets.sh` is then the one
place that lists them, and a new test reads the lists there and compares them with spec rule 11.

## Components touched
- New: `deploy/` (base, `k3d`, `k3s`, scripts, smoke test), three Dockerfiles, `.dockerignore`, `.github/workflows/release.yml`,
  `src/app/healthz/route.ts`, `services/bridge/src/heartbeat.ts`, `services/bridge/test/histories/`.
- Changed: `next.config.ts` (`output`), `isPublicPath`, the bridge's `config.ts`, `relay.ts`, `worker.ts`, `main.ts`, the agent's
  `config.py` and guard, `ci.yml`, guardrails, READMEs, `docs/dev-setup.md`, `docs/architecture.md`.
- New development dependency: `pip-audit` (CI only, for the dependency scan).

## Testing
- Unit (`npm test`): `src/test/deployment.test.ts` reads the files in `deploy/` and the workflows: pinned images, limits, secret lists, no
  test settings in production, order of the release (criteria 2, 5, 6, 8, 10, 13). Web health route (9). Bridge heartbeat (11).
- Agent (`pytest`): the limit (12), prompts (4).
- Images in CI: user, files, prompts, missing build value (3, 4).
- k3d in CI: start, network, full smoke, restart, going back, lost Temporal data (1, 7, 11, 14, 15, 17, 19, 20).
- Engine tests in CI: replay of saved histories (16).
- By hand, written down with date: production smoke test and the time to go back (18, 19).

## Risks and rollback
- **The machine is too small.** T8 measures first. Way out: a bigger machine, or the web app elsewhere (ADR 0013).
- **One machine holds the service-role key.** Root there can read everything. Hence few open ports, updates, encrypted secrets, no
  other use of the machine. If it is broken into: change every secret of rule 11 first.
- **A migration breaks the running version.** Rule 22, criterion 14, and a dump before.
- **A stuck workflow after a release.** Saved histories catch it in CI. If it happens anyway: release the old bridge if rule 28 allows it,
  otherwise add `patched()` and release again. The database still has every decision.
- **512 history shards may be heavy for a small Postgres.** T5 measures it before any real data exists, because it cannot change later.
- **The release workflow is powerful.** Only by hand, only from `main`, secrets per step, SSH key limited to one script.
- **Free plans change.** ADR 0013 has the numbers and the date. Other limits for issue #22, read 2027-01-01: Upstash Redis free has 500,000
  commands a month and 250 MB (https://upstash.com/pricing/redis), not needed with Redis in the cluster; Grafana Cloud
  free has 10,000 series, 50 GB logs, 50 GB traces, 14 days (https://grafana.com/pricing/).
- **Undoing this spec:** delete the cluster. The app in Supabase is untouched, and local development works as before.
