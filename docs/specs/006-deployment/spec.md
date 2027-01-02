# 006 Deployment

- Status: reviewed
- Owner: nihass-dot
- Related ADRs: 0003 (Temporal), 0005 (agent boundary), 0006 (Gemini), 0007 (bridge), 0009 (Redis), 0013 (web app hosting), 0014 (Coolify and Docker Compose)

## Goal
Today Approval Desk runs only on a developer's computer, in four terminals. This spec says how the whole stack runs as
containers: on a laptop, started with one command, and on one server with Coolify. It says where images come from, how secrets
get in, in which order a release goes out, how we know it works, and how to go back. Everything must be free or nearly free.

Revised 2027-01-02: one server with Coolify and Docker Compose, instead of k3d and k3s (ADR 0014).

## User stories
- As a developer, I can start the whole stack on my laptop with one command, so that I see what production will do.
- As the operator, I can release one commit, see that it works, and go back to the one before, so that a bad release is short.
- As the operator, I know which secret each part holds, so that a leak in one part stays small.
- As an approver, my waiting approvals survive a release, so that no decision or deadline is lost.

## Rules and behavior

### What runs where
1. **The parts.** Supabase (database, sign-in, files) stays hosted and is not part of this spec (issue #22). Everything else is one
   Docker Compose file, `deploy/compose.yaml`, on one server: Oracle's Always Free ARM server (2 cores, 12 GB) for a demo, a small
   paid server (2 cores, 8 GB) for real customers.

   | Part | Image | Public | Keeps data |
   |---|---|---|---|
   | Web app | built here | **yes**, HTTPS only | no |
   | Agent service | built here | no | no |
   | Bridge | built here | no, and it listens on no port | no |
   | Temporal server | `temporalio/server` | no | in its Postgres |
   | Temporal's schema and namespace jobs | `temporalio/admin-tools` | no | no; each runs once per deployment |
   | Temporal's Postgres | `postgres` | no | yes, one volume |
   | Redis | `redis` | no | no |
   | Backup (spec 011), asleep except at night | built here | no | no |
   | OpenTelemetry Collector (optional, spec 005) | see spec 005 | no | no |

   One container of each. Coolify itself and its proxy run on the same server.
2. **Private by network, not by promise.** Two parts can talk only if they share a network, and each pair that must talk has its own:
   proxy and web; web and Redis; bridge and agent; bridge and Temporal; Temporal, its schema job and its Postgres. These have no way to
   the internet, except the first. The agent, the bridge and the backup each have one network, alone on it, for the internet. No part
   publishes a port (`ports:`), because a published port bypasses the server's firewall.

   What this does not do: Docker networks do not limit which internet address or port is called, so "agent to Gemini only" and
   "port 443 only" are not enforced. A part with internet access can also try the server's own ports and the cloud's metadata
   address. The operator blocks the metadata address once (`docs/release.md`).
3. **The server** opens ports 80 and 443 to everyone, and SSH with keys only. Coolify's ports 8000, 6001 and 6002 are closed once its
   dashboard has its own domain. Port 80 only redirects to HTTPS. **The dashboard shows and changes every secret**, so it has HTTPS,
   two-factor sign-in, one user, and its API stays off.
4. **Temporal** is the plain server image, not `auto-setup` (deprecated) and not `start-dev`. A job with the matching
   `admin-tools` image makes and upgrades its two databases. The number of history shards is set before the first start and can
   never change; Temporal's guide for small installs says 512. Closed workflows are kept 7 days. Its web page is not installed.

### Images
5. **Four images**, built only by GitHub Actions from `main`, for `linux/amd64` and `linux/arm64`, and pushed to GitHub's registry (GHCR):
   `ghcr.io/nihass-dot/approval-desk-web`, `-agent`, `-bridge` and `-backup`. So the same release runs on either server. The server only
   pulls: building there would starve what runs. Images for a laptop are built on the laptop and never pushed.
6. **The tag is the full commit SHA.** A tag is never moved and `latest` is not used. Images we do not build are pinned to an exact
   version and digest.
7. **The web image belongs to one environment.** Next.js writes the `NEXT_PUBLIC_*` values into the JavaScript at build
   time, so its tag is `<sha>-<environment>`, for example `<sha>-production`. The agent and bridge images are the same
   everywhere. The build stops if a `NEXT_PUBLIC_*` value is missing or wrong. So a laptop can never test with a released web
   image: it builds that commit's own, also for the previous release.
8. **What is in an image.** Only what it needs to run: no `.env*` file, no secret, no tests. It runs as a normal user, not
   root, with a read-only file system and no Linux capabilities. The agent's image holds `agent_service/prompts/*.md`.
9. **The fake provider never runs in production.** `EXTRACTION_PROVIDER=fake` may appear in `deploy/compose.local.yaml` only,
   `EXTRACTION_FAKE_MARKERS` and `WORKFLOW_TIME_SCALE` in neither file. The bridge runs with `NODE_ENV=production`, so it refuses a
   shorter clock by itself.

### Secrets and settings
10. **No secret is ever in the repository**, in an image, in a build argument, in a log or in a CI artifact. Only names are.
11. **Each part gets only its own.** Each checks its settings at start, and a wrong one is named without its value.

    | Part | Secret | Not secret | Checked in |
    |---|---|---|---|
    | Web, at build | none | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_APP_URL`, `NEXT_DEPLOYMENT_ID` (the SHA) | `src/lib/env.ts` |
    | Web, running | `REDIS_PASSWORD`, inside `REDIS_URL` | `CLIENT_ADDRESS_HEADER` (optional), `PORT`, `HOSTNAME` (read by Next.js itself) | `src/lib/env.ts` |
    | Agent | `AGENT_SERVICE_TOKEN`, `PROVIDER_API_KEY` | `EXTRACTION_PROVIDER`, `PROVIDER_MODEL`, `AGENT_MAX_PER_MINUTE` | `agent_service/config.py` |
    | Bridge | `SUPABASE_SERVICE_ROLE_KEY`, `AGENT_SERVICE_TOKEN`, `BRIDGE_PING_URL` (optional), `BRIDGE_MAIL_API_KEY` (optional) | `SUPABASE_URL`, `AGENT_SERVICE_URL`, `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `BRIDGE_POLL_MS`, `BRIDGE_RECONCILE_MS`, `BRIDGE_WORKFLOW_BUNDLE` (set by the image), `BRIDGE_HEARTBEAT_DIR`, `BRIDGE_MAIL_FROM`, `BRIDGE_APP_URL`, `BRIDGE_MAIL_DAILY_CAP` (optional, spec 004 rule 25) | `services/bridge/src/config.ts` |
    | Temporal and its schema job | `TEMPORAL_DB_PASSWORD`, as `POSTGRES_PWD` and `SQL_PASSWORD` | `POSTGRES_SEEDS`, `POSTGRES_USER`, `NUM_HISTORY_SHARDS` | Temporal |
    | Temporal's namespace job | none | `TEMPORAL_ADDRESS` | Temporal |
    | Temporal's Postgres | `TEMPORAL_DB_PASSWORD`, as `POSTGRES_PASSWORD` | `POSTGRES_USER` | Postgres |
    | Redis | `REDIS_PASSWORD` | none | Redis |
    | Collector | named in spec 005 | named in spec 005 | spec 005 |
    | The server's Docker | a GitHub token that may only read packages (`read:packages`), for GHCR | none | `docker login`, before the first release |
    | CI job `Publish images` | GitHub's own `GITHUB_TOKEN`, for that run only | the three `NEXT_PUBLIC_*` (repository variables) | the job |
    | Operator's computer | Supabase access token and database password, for migrations | the project's reference | `supabase` |
    | Backup (spec 011) | `PGPASSWORD`, `SUPABASE_S3_KEY_ID`, `SUPABASE_S3_SECRET`, `BACKUP_B2_KEY`, `BACKUP_PING_URL` | `PGHOST`, `PGPORT`, `PGUSER`, `SUPABASE_S3_URL`, `SUPABASE_S3_REGION`, `BACKUP_B2_KEY_ID`, `BACKUP_TARGET`, `BACKUP_PUBLIC_KEY`, `BACKUP_KEEP_DAYS` | `jobs/backup/lib.sh` |
    | Cleanup workflow (spec 007) | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (unchanged) | `CLEANUP_APPLY` | `jobs/cleanup/env.ts` |

    The web app never gets the service-role key, the agent's address or secret, or Temporal's address. The agent never gets
    a Supabase name. The backup job's secrets are named where it is built.
12. **How they get in.** The operator types them into Coolify's environment variables and locks the secret ones. `deploy/.env.example`
    lists the names. `compose.yaml` gives each part its own by name. **Coolify must run the file in its raw mode**: in the normal mode
    it gives every container all variables and joins them all to one network, which breaks rules 2 and 11. On a laptop
    `deploy/local.ts` invents throwaway values and takes the local Supabase key.
13. **Changing a secret:** change it in Coolify and deploy the same commit again. The agent's token changes in agent and bridge together;
    a reading that fails in between is tried again by the workflow. The registry token is changed with `docker login` on the server.
    The password of Temporal's Postgres is set when its volume is made: change it in the database first.
14. **Real invoices need a paid model plan** (ADR 0006). The free Gemini key may be used only while every invoice is invented.

### Size
15. **Limits.** These are starting values, not measurements. Task T8 measures them and corrects this table.

    | Part | CPU limit | Memory reserved | Memory limit |
    |---|---|---|---|
    | Web | 1 | 256 MB | 512 MB |
    | Agent | 0.5 | 192 MB | 512 MB |
    | Bridge | 0.5 | 384 MB | 768 MB |
    | Temporal | 1 | 384 MB | 1024 MB |
    | Temporal's Postgres | 0.5 | 256 MB | 512 MB |
    | Redis | 0.1 | 32 MB | 96 MB |
    | Backup, asleep except at night | 0.5 | none | 512 MB |
    | **Together** | | **1504 MB** | **3936 MB** |
    | Collector, if used | 0.2 | 96 MB | 256 MB |

    Coolify asks for at least 2 cores and 2 GB for itself. So 2 cores and 8 GB are enough on paper, and Oracle's 12 GB leave room.
    With 4 GB there is almost nothing to spare.
16. **Free-tier use.** The bridge asks the database for work all the time. At the default of once a second that is
    about 2.6 million requests a month. If one answer were 1 KB (a guess), that is about half of Supabase's free 5 GB.
    Production starts with `BRIDGE_POLL_MS=5000`. This traffic should also keep a free project from being paused, but
    Supabase does not promise that.

### Health
17. **Health checks.** A check says whether this part is well, never whether another one is. Otherwise an outage at Supabase
    would take everything down.

    | Part | Check |
    |---|---|
    | Web | `GET /healthz`: public, checks the settings, calls nobody, `no-store`, answers only `{"status":"ok"}`. The proxy sends no visitor to a web app that is not well |
    | Agent | `GET /healthz`, without a secret |
    | Bridge | its heartbeat files, see below |
    | Temporal | its port answers; the namespace job then proves that it works |
    | Postgres, Redis | `pg_isready`, `redis-cli ping` |

    **The bridge's heartbeat.** At its start and after every round the bridge touches the file `alive`, whether or not the round worked, and
    the file `ready` only if it worked and Temporal answers. The bridge counts as healthy while `ready` is younger than 3 minutes. Docker never restarts a
    container for being unhealthy, so the check itself ends a bridge whose `alive` is older than 3 minutes, and its restart policy
    starts it again. (A failing relay still does a round at least once a minute.) So the bridge still opens no port.

    **Being told.** With `BRIDGE_PING_URL` set, the bridge calls it about once a minute while its rounds work, and a free outside
    monitor (Healthchecks.io) emails the owner when the calls stop. It also notices that the whole server is gone.

    **Reading at once.** The bridge asks the agent for at most 4 readings at a time; the engine retries the others.
18. **Stopping.** On SIGTERM each part finishes the work in hand. The bridge gets 60 seconds, the web app 30, the agent 50. Coolify uses its
    own setting for all parts instead, so the operator sets that to 60 (`docs/release.md`).

### The agent's own limit
19. The agent accepts at most `AGENT_MAX_PER_MINUTE` requests a minute (1 to 600, default 30), counted in memory after the token check. Above
    that it answers 429 with the existing code `provider_quota` and the detail `rate_limit`, before it reads the file. To the bridge
    that is a reading that waits, not a failed one: it asks nobody for 20 seconds and then goes on, so a backlog of any size is read in the end. `/healthz` is never limited. This protects the model bill if the bridge or its token misbehaves.

### Releasing
20. **A release is one commit** on `main` whose CI is green. A person starts it by hand; nothing deploys on merge ("Auto deploy" is
    "Manual deployments only" in Coolify). CI has no access to the server, to Coolify or to the hosted database.
21. **Order:** (a) the commit's CI is green and its three images exist; (b) backup, then database migrations, from the operator's computer;
    (c) the commit is set and deployed in Coolify; (d) smoke test. A step that fails stops the release. `docs/release.md` is the list
    to follow. Coolify pulls all images before it stops anything, so a missing image changes nothing.
22. **Migrations come first, so they must fit the version that is still running.** Add first; remove only in a later release,
    when nothing uses the old thing. Migrations go out with `npx supabase db push --remote` and are never undone: a mistake is
    fixed by a new migration.
23. **Backup before a migration.** Supabase's free plan has no automatic backups. Before a release with migrations the operator runs
    the backup of spec 011 once more and waits for `done`. It holds customers' data, so CI never makes or stores it.
24. **The old version stops before the new one starts.** Coolify stops every part, Temporal too, and then starts the new ones. So two
    versions never work on the same workflows, and the site is away for that time (T8 measures it; expected: one to three minutes).
    Nothing is lost: work waits in the outbox, and deadlines that passed fire once, late. Release when few people work.
25. **Changing the order of the workflow's steps while approvals wait.** A waiting approval is replayed by the new code. If
    the steps come in another order, it gets stuck (spec 004, "Known and accepted"). CI today replays only histories made
    by the same version. So:
    - each release that changes the workflow keeps sample histories of the version before it, and CI replays them too. They
      hold ids and fixed words only, and come from tests, never from production;
    - a changed order needs the SDK's `patched()`, or the operator waits until no approval is open (up to three times an
      organization's `sla_hours`);
    - a `patched()` branch is removed only when no workflow from before it is left.

### Checking and going back
26. **Smoke test** (`deploy/smoke.ts`). On a laptop it is the whole path: sign in, upload an invented invoice, see it wait for approval,
    approve it, see it approved. In production it changes nothing: the site answers over HTTPS, shows the SHA that was released,
    `/sign-in` is there, `/healthz` is fine, port 80 redirects, and the private ports and Coolify's do not answer. It runs from outside the
    server. The operator also looks in Coolify whether every part is healthy, and after the first release uploads one invented invoice.
27. **Going back** is a release of an earlier SHA without the migration step. It must take less than 10 minutes. It is safe because of
    rule 22. Images are never deleted from the registry automatically; the last five releases must stay.
28. **When the bridge cannot go back.** If the newer bridge has already started or moved workflows on a changed step order, the old
    code cannot replay them. One commit is one release, so then nothing goes back, and the problem is fixed by a new release. The notes
    of such a change say so before it goes out.
29. **Losing Temporal's data** loses no approval: the facts and deadlines are in Supabase, and the bridge starts a missing
    workflow again (spec 004). So Temporal's Postgres has no backup in this version. T7 proves it.
    After a restore of Supabase (spec 011), start with an empty Temporal too.

## Edge cases
- The server restarts: Docker starts everything again, in any order, and each part waits or is restarted until the others are there.
  Deadlines that passed meanwhile fire once, late.
- Oracle takes the free server back (it may when it looks idle): the site is gone until a new one is set up. Invoices and
  approvals are in Supabase. That is why it is for a demo only.
- Supabase is away or paused: the web app shows errors, nothing restarts, and the bridge waits and carries on.
- Temporal is not up yet when the bridge starts: the bridge stops with code 1 and Docker starts it again.
- Redis is away or restarted: requests go on without limits (ADR 0009). Remembered upload keys are lost.
- The registry is away or its token has expired: what runs goes on. A deployment stops before it changes anything.
- A page was open during a release: the browser loads the new version on the next click. A form sent from the old page may have to be sent again.
- The migration worked but a later step failed: the old version goes on, or is deployed again, with the new database (rule 22).
- The disk is full: Temporal stops and nothing is approved. Each part's log is limited to 30 MB. Coolify can clean up old images and
  warn about the disk.
- A file of exactly 4 MiB: the proxy must let about 5 MB through, so that the app gives its own clear message.

## Acceptance criteria
1. Given a clean laptop with Docker, Node and local Supabase running, when the developer runs the documented commands (at
   most five), then every part is ready and the site opens.
2. Given a commit on `main` with green CI, then images for both processors exist in GHCR under exactly that SHA, and no workflow,
   Dockerfile or Compose file uses `latest` or an unpinned image.
3. Given a missing or invalid `NEXT_PUBLIC_*` value, then the web image build fails and names it.
4. Given the three images, then none runs as root or holds a `.env` file or a known secret name with a value, and the
   agent's can load its prompts.
5. Given the repository, then every secret of rule 11 appears by name only, each part is given only its own
   names, and the guardrails list every allowed file.
6. Given the production settings, then `fake`, `EXTRACTION_FAKE_MARKERS` and `WORKFLOW_TIME_SCALE` are not in them.
7. Given the running stack, when a container on another network calls the agent, Temporal, Postgres or Redis, then it gets no
   connection; the bridge listens on no port; only the web app has a public address.
8. Given any part, then it has CPU and memory limits, and the limits add up to less than the smallest server has left beside Coolify.
9. Given a running web app, when `GET /healthz` is called without signing in, then it answers 200 with a fixed body; given wrong
   settings, then it is not 200. It works with Supabase away.
10. Given the agent, then its container is checked at `GET /healthz`.
11. Given a bridge whose relay hangs, then it is restarted; given Supabase or Temporal is away, then it is not restarted by its check but is
    not healthy.
12. Given more than `AGENT_MAX_PER_MINUTE` requests in a minute, then the agent answers 429 `provider_quota`, and the invoice
    waits without using up one of its attempts.
13. Given a release, then migrations, deployment and smoke test happen in that order, a failed step stops the rest, and no workflow can deploy.
14. Given the database after the new migrations, then the previous release still passes its smoke test.
15. Given a release, then the old bridge has stopped before the new one starts, and an approval waiting meanwhile
    can still be decided.
16. Given histories saved by the previous version, when CI replays them with the new workflow code, then a changed
    step order without `patched()` fails the build.
17. Given the stack on a laptop, when the smoke test runs, then an invented invoice goes from upload to approved.
18. Given a production release, then the read-only smoke test passes, and fails if the SHA is not the released one or a
    private port answers.
19. Given a bad release, when the operator releases the earlier SHA, then the site runs that version in less than 10 minutes, with
    no migration run.
20. Given Temporal's data is lost while an approval waits, then the approval can still be decided and keeps its deadline.
21. Given a known high-severity problem in a dependency of any of the three parts, then CI reports it and fails.

## Out of scope
- Creating the hosted Supabase project, its settings and mail (issue #22, `docs/dev-setup.md`).
- The backup job itself, and what is measured, dashboards and alerts (spec 005).
- More than one server, more than one container of a part, automatic scaling, releases without any interruption.
- A staging environment and previews for each pull request.
- Automatic release on merge.
- Changing the cleanup job: it stays a scheduled GitHub Actions run (spec 007).

## Answered questions (2027-01-02)
1. **Where does the web app run?** On the same server as the rest (ADR 0013).
2. **Which machine?** Oracle's free ARM server for a demo, a small paid one for real customers. Images are built for both processors, so
   this no longer has to be known before building.
3. **Are the images public or private?** Private. The server has a token that can only read packages (rule 11).
4. **How does CI reach the machine?** It does not. A person deploys in Coolify.
5. **May CI hold the database password for migrations?** No. The operator runs them.
6. **Is a short interruption at each release acceptable?** Yes (rule 24). It now includes the site, not only approvals.

## Open question
- **Which domain**, and who renews it? Two names are needed: one for the site, one for Coolify's dashboard.
