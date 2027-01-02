# 006 Plan

## Approach
One Compose file, `deploy/compose.yaml`, runs everything except Supabase. Coolify runs it on the server; a small override runs the same
file on a laptop. GitHub Actions builds and tests the images for both processors and pushes them; a person deploys one SHA in Coolify.
Key trade-off: one server, one container of each part and a hand-started release are simple and nearly free, but the site is down
when the server is, and for a few minutes during each release. Decisions: ADR 0013 and ADR 0014.

## Data
No table, no migration, no policy. New outside Supabase: one Docker volume for Temporal's Postgres.

Order for schema changes, from this spec on (spec rule 22): a pull request that removes or renames something that the running
release uses must be split into two releases.

## Contracts
- **Web** `GET /healthz`: 200 `{"status":"ok"}`, or 503 `{"status":"misconfigured"}`, `Cache-Control: no-store`. The handler reads the
  request before `getEnv()`, or it would be prerendered at build time. Exactly this path is in `isPublicPath`. It calls neither Supabase nor Redis.
- **Web version:** the build gets `NEXT_DEPLOYMENT_ID=<sha>`. Next.js 16 then puts it in the page (`data-dpl-id`), and the smoke test
  reads it there. It also makes old open pages reload after a release.
- **Bridge:** `BRIDGE_HEARTBEAT_DIR` (optional absolute path, read in `config.ts`). Not set: no files. The relay calls `alive` after every round and
  `healthy` after a good one; only `heartbeat.ts` touches files. `alive` holds the process number. `node src/healthcheck.ts <dir>` answers 0 when
  ready, else 1, and ends a bridge that hangs. That needs `init: true`, because process 1 cannot be killed from inside its container.
- **Agent:** `AGENT_MAX_PER_MINUTE` (whole number, 1 to 600, default 30, read in `config.py`). 429,
  `{"error":{"code":"provider_quota","detail":"rate_limit"}}`. Counted after the token check and before the body is read.
- **Smoke script** `node deploy/smoke.ts --url <address> --sha <sha> [--full]`. `--full` writes data and refuses any address
  that is not this computer.
- **Laptop** `node deploy/local.ts up [commit]` (empty Temporal), `again [commit]` (stops everything and starts that commit with Temporal's data kept,
  as a release does) and `down`. The throwaway passwords are computed from the local Supabase key, so they are the same each time and written nowhere.

## Images
| Image | Base | Notes |
|---|---|---|
| web (`Dockerfile`) | `node:22.24.0-bookworm-slim` | `output: "standalone"`, plus `.next/static`. Built on the builder's own processor, since the result is plain JavaScript; the image resizer `sharp` is native, not used, and removed. Checks the three `NEXT_PUBLIC_*` before building. The build downloads Google fonts, so it needs the internet |
| agent (`services/agents/Dockerfile`) | `python:3.13.18-slim-bookworm` | `requirements.txt` only, ready-made packages only; copies `agent_service/` **with `prompts/*.md`**. One `uvicorn` process, because the limit counts in memory |
| bridge (`services/bridge/Dockerfile`) | `node:22.24.0-bookworm-slim` | Not Alpine: Temporal's SDK needs glibc, and the system's certificates. `npm ci --omit=dev --ignore-scripts`. Starts `node src/main.ts` directly, so that SIGTERM arrives. Node's memory limit is about 80% of the container's. The workflow's code is prepared while the image is built (`src/bundle.ts`): the compiler that the SDK would use at every start unpacks itself into a folder it can write to and run from, and a locked container has none (found by the first run of `Deployment (Compose)`, 2027-01-02) |

Source for the bridge notes: https://docs.temporal.io/develop/typescript/workers/run-worker-process (read 2027-01-01).

- **Every pull request:** all three are built and started in CI on an amd64 and on an arm64 machine, not pushed.
- **`main`:** built for both processors and pushed to GHCR. The web image needs the repository variables `NEXT_PUBLIC_*`; until they
  exist (issue #22) it is left out with a notice.
- **Laptop:** `deploy/local.ts` builds what is committed (`git archive`), never the files as they lie there.
- **Build context:** each `.dockerignore` leaves everything out and lets in only what is needed, never `.env*`.

## What Coolify does, and what we rely on
Read on 2027-01-02. Current release: v4.7.13. "Source" is the `v4.x` branch of https://github.com/coollabsio/coolify, not documentation, so it
can change without notice: T10 checks these points on the server before the first release.

| Point | Where |
|---|---|
| A Git application can run a Compose file with `image:` only; paths come from Base Directory and Docker Compose Location | https://coolify.io/docs/applications/builds/docker-compose, https://coolify.io/docs/applications/configuration/general |
| In the normal mode every service gets `env_file: .env` with all variables, and joins one shared network | source: `bootstrap/helpers/parsers.php`. The documentation does not say it |
| "Raw (deploy file as-is)" leaves the file alone; proxy labels and networks are then ours | https://coolify.io/docs/applications/builds/docker-compose |
| Also in raw mode it makes a network named after the application's id, joins the proxy to it, and writes `SOURCE_COMMIT` and `COOLIFY_RESOURCE_UUID` where Compose reads them | source: `app/Jobs/ApplicationDeploymentJob.php`. The two names: https://coolify.io/docs/applications/configuration/environment-variables |
| It pulls images before it stops the running version, then stops all of it, then starts the new one | source: as above. No rolling updates for Compose: https://coolify.io/docs/applications/deployments/rolling-updates |
| It stops every container after the application's own stop grace period (default 30 seconds), whatever the file says | source: `graceful_shutdown_container` in `app/Jobs/ApplicationDeploymentJob.php` |
| Rolling back in the dashboard lists images that Coolify tagged, so for us going back is deploying the earlier commit | https://coolify.io/docs/applications/deployments/rollbacks |
| "Manual deployments only" turns off deploying on a push (the default is on) | https://coolify.io/docs/applications/configuration/advanced |
| A private registry needs `docker login` on the server; the token is stored there readable, not encrypted | https://coolify.io/docs/applications/builds/docker-registries |
| Health checks come from the Compose file; Traefik sends nobody to an unhealthy container | https://coolify.io/docs/applications/configuration/health-checks |
| Scheduled tasks run a command inside a running container, with a cron time | https://coolify.io/docs/core/automation/scheduled-tasks/create-a-task |
| Needs 2 cores, 2 GB, 10 GB disk; amd64 or arm64 | https://coolify.io/docs/start-with-self-hosted |
| Ports 8000, 6001, 6002 can be closed once the dashboard has a domain; a published port can bypass `ufw` | https://coolify.io/docs/core/infrastructure/servers/firewall |
| Two-factor sign-in per user; the API is off until an administrator turns it on | https://coolify.io/docs/core/security/authentication/2fa, https://coolify.io/docs/api/authorization |
| Its own backup holds settings and encrypted secrets, not our data; the key `APP_KEY` must be kept separately | https://coolify.io/docs/core/backup-and-recovery/instance-backup |

**Published images are built a second time**, for both processors at once, from the same commit. So what CI started and looked at is an equal
build, not the same file. The smoke test after a release is what checks the released ones.

Coolify's own key `exclude_from_hc` is not used: in raw mode Docker Compose would refuse it.

## Temporal
Follows the official example (https://github.com/temporalio/samples-server/tree/main/compose, read 2027-01-02) and
https://docs.temporal.io/self-hosted-guide/small-deployment: Postgres, a schema job, the server, a namespace job. Version 1.33.0. Both images exist
for amd64 and arm64 (Docker Hub, read 2027-01-02). Read in the images and in the server's source for 1.33.0 (2027-01-02, not run): the server keeps its settings in memory and writes no file, both images
run as user 1000 and have `nc` and `sh`, and the schema job changes nothing in a database that is already there. Different from the example: 512 shards (the example leaves it at 4), 7 days,
a read-only file system, an empty file of dynamic settings (the image has none and the server wants one), and
`TEMPORAL_BROADCAST_ADDRESS=127.0.0.1`, because the container is on two networks and its start script would find two addresses.

Upgrading Temporal: one minor version at a time, server and `admin-tools` together. Never in the same release as our code.

## Laptop
Needs Docker, Node and `npm run db:start`. Commands: `docs/dev-setup.md`, "The whole stack in containers".

Two mistakes in the first plan are settled:
- **Reaching the local Supabase.** It is on the laptop, port 54321, which the old rule "internet on port 443 only" blocked. Docker networks do
  not limit ports, and the web app and bridge get the name `host.docker.internal` for the laptop. The web image has one Supabase
  address, used by the container and by the browser, so the browser needs that name too: Docker Desktop provides it, on
  Linux it is one line in `/etc/hosts`.
- **Testing the previous release.** Its web image has production's address inside. `deploy/local.ts up <commit>` builds that commit's web
  image again, with the local address. It starts with an empty Temporal, and with the database as it is, new migrations included.

The site is at http://localhost:3000, the address that the local sign-in links already allow. So `npm run dev` must not run at the same time.

Differences from the server: fake provider, lost workflows looked for every 20 seconds (`BRIDGE_RECONCILE_MS`) instead of every 5 minutes, no proxy and no TLS, images built here, local Supabase, throwaway secrets.

## Server
Once, by the operator, in this order: `docs/release.md`, "Setting up the server". Each release: the same file, "A release".

The proxy is Coolify's Traefik. Its labels are in `compose.yaml`: HTTPS with a Let's Encrypt certificate, and a redirect from port 80.
Traefik has no limit on the size of a request unless one is configured, so 4 MiB files pass.

## CI jobs
Existing job names stay as they are (the branch ruleset uses them), except `Dependency scan`, which was never in it.

| Job | When | Does | Secrets |
|---|---|---|---|
| `Images (amd64)`, `Images (arm64)` | pull request, `main` | builds three images, starts and checks them (`deploy/check-images.sh`, criteria 3, 4) | none |
| `Publish images` | `main`, after all other jobs | builds four images (the backup of spec 011 too) for both processors and pushes; skips a tag that exists | `GITHUB_TOKEN`; the only job with `packages: write` |
| `Dependency scan / Scan` (exists) | pull request, `main`, every Monday | `npm audit` for the web app and the bridge, `pip-audit` for the agent; fails on high | none |
| `Deployment (Compose)` (T7; passes since 2027-01-02) | pull request, `main` | local Supabase, `deploy/local.ts up`, the full smoke test, then `deploy/scenarios.spec.ts`: the network test, a release, lost engine data. Shows each part's memory as a notice. After a failure `deploy/say-state.sh` shows what the containers say | local throwaway values |
| `Approval workflow (Temporal)` (exists) | as today | also replays the saved histories of earlier versions (T9) | as today |

The ARM machine `ubuntu-24.04-arm` is free for public repositories (https://docs.github.com/en/actions/reference/runners/github-hosted-runners, read
2027-01-02). No third-party action is used: plain `docker` commands, with the two helper images pinned by digest.

## Guardrail tests that change on purpose
In `src/test/guardrails.test.ts`. Each change names its files and says why. Nobody writes a name in a clever way to get past a test.

| Test | Change |
|---|---|
| "keeps the provider key's name and the provider's address out of every code and config file outside the agent service" | allow the files that hand it over by name: `deploy/compose.yaml`, `compose.local.yaml`, `.env.example`, `local.ts`, and the test of them |
| "reads the service-role key only in the cleanup job, ..." | allow `deploy/compose.yaml`, `local.ts`, `check-images.sh` (an invented value), and the test of them |
| "reads the server-only settings only for the limits store" | allow `src/app/healthz/route.ts`, which checks them and uses none. Its name now ends in "and to check them" |
| "opens no port", "reads its environment, and names its secrets, only in config.ts", "logs nothing: ..." (bridge) | no change: the heartbeat is a file, its folder is read in `config.ts` and given to the check as an argument, and the check says nothing |
| "gives the agent no database client, no Supabase key and no storage access" | no change; it also reads the agent's Dockerfile |

## Dependencies
- `yaml` (development only, ISC): `src/test/deployment.test.ts` reads the Compose file and the workflows with it. Checking them as text would miss what an
  anchor or an override does.

## Testing
- Unit (`npm test`): `src/test/deployment.test.ts` reads `deploy/`, the Dockerfiles and the workflows: pinned images, limits, secret lists, networks, no
  test settings in production (criteria 2, 5, 6, 7, 8, 10, 13). `deploy/site.test.ts` the smoke test (18). Web health route (9). Bridge heartbeat (11).
- Agent (`pytest`): the limit (12).
- Images in CI: user, files, prompts, missing build value (3, 4).
- Compose in CI, T7: start, network, full smoke, release, lost Temporal data (1, 7, 15, 17, 20). Not in CI: a hung bridge and Supabase away (11) take too
  long, and there is no previous release yet (14, 19).
- Engine tests in CI: replay of saved histories (16).
- By hand, written down with date: production smoke test and the time to go back (18, 19).

## Risks and rollback
- **Raw mode is turned off by mistake.** Then every container has every secret, and all of them share a network. `docs/release.md` checks it after
  each change of the application's settings.
- **One server holds the service-role key.** Root there, or a sign-in to Coolify, can read everything. Hence few open ports, updates, two-factor
  sign-in, no other use of the server. If it is broken into: change every secret of rule 11 first.
- **The server is too small.** T8 measures. Way out: a bigger server, or the web app elsewhere (ADR 0013).
- **Oracle takes the free server back.** It may when, for 7 days, CPU, network and memory are all under 20%
  (https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm, read 2027-01-02). 20% of the memory is 2.4 GB, and
  this stack with Coolify may stay near that. Nothing that matters is only there.
- **A migration breaks the running version.** Rule 22, criterion 14, and a backup before.
- **A stuck workflow after a release.** Saved histories catch it in CI. If it happens anyway: release the old version if rule 28 allows it,
  otherwise add `patched()` and release again. The database still has every decision.
- **512 history shards may be heavy for a small Postgres.** Measured in CI on 2027-01-02, after one invoice: Temporal 219 MB and its Postgres 102 MB, both
  nearly idle. So 512 stays. The others: bridge 142 MB, web 87 MB, agent 47 MB, Redis 4 MB; about 600 MB in all. Under load: T8.
- **The read-only file systems work** with Temporal, Postgres and Redis (same run).
- **An organization named "Healthz"** would get the address `/healthz` and not see its start page. The name should join the reserved ones
  (`reserved_org_slugs()`) with the next migration.
- **Free plans change.** ADR 0013 and 0014 have the numbers and the dates.
- **Undoing this spec:** delete the application in Coolify and its volume. Supabase is untouched, and local development works as before.
