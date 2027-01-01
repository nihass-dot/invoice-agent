# 006 Deployment

- Status: draft
- Owner: nihass-dot
- Related ADRs: 0003 (Temporal), 0005 (agent boundary), 0006 (Gemini), 0007 (bridge), 0009 (Redis), 0013 (web app hosting, proposed)

## Goal
Today Approval Desk runs only on a developer's computer, in four terminals. This spec says how the whole stack runs as
containers: first on a laptop with k3d, started with a few commands, and later on one small machine with k3s. It says where
images come from, how secrets get in, in which order a release goes out, how we know it works, and how to go back.
Everything must be free or nearly free.

## User stories
- As a developer, I can start the whole stack on my laptop with a few commands, so that I see what production will do.
- As the operator, I can release one commit, see that it works, and go back to the one before, so that a bad release is short.
- As the operator, I know which secret each part holds, so that a leak in one part stays small.
- As an approver, my waiting approvals survive a release, so that no decision or deadline is lost.

## Rules and behavior

### What runs where
1. **The parts.** Supabase (database, sign-in, files) stays hosted and is not part of this spec (issue #22).

   | Part | Image | Public | Keeps data | Replicas |
   |---|---|---|---|---|
   | Web app | built here | **yes**, HTTPS only | no | 1 |
   | Agent service | built here | no | no | 1 |
   | Bridge | built here | no, and it listens on no port | no | 1 |
   | Temporal server | `temporalio/server` | no | in its Postgres | 1 |
   | Temporal's Postgres | `postgres` | no | yes, one volume | 1 |
   | Redis | `redis` | no | no | 1 |
   | OpenTelemetry Collector (optional, spec 005) | see spec 005 | no | no | 0 or 1 |

2. **Private by network, not by promise.** Nothing may connect to anything unless a network policy allows it. Allowed inside
   the cluster: ingress to web; web to Redis; bridge to agent; bridge to Temporal; Temporal and its schema job to its
   Postgres; web, bridge and agent to the collector; all to the cluster's DNS. Allowed to the internet, port 443 only:
   web, bridge, agent and collector. A network policy cannot name a host, so "agent to Gemini only" is not enforced.
   Certificates are fetched by the ingress.
3. **The machine** opens ports 80 and 443 to everyone, and SSH with keys only. The Kubernetes port 6443, the other k3s ports
   and Temporal's 7233 are closed from outside. Port 80 only redirects to HTTPS.
4. **Temporal** is the plain server image, not `auto-setup` (deprecated) and not `start-dev`. A job with the matching
   `admin-tools` image makes and upgrades its two databases. The number of history shards is set before the first start and can
   never change; Temporal's guide for small installs says 512. Closed workflows are kept 7 days. Its web page is not installed.

### Images
5. **Three images**, built only by GitHub Actions from `main`, and pushed to GitHub's registry (GHCR):
   `ghcr.io/nihass-dot/approval-desk-web`, `-agent` and `-bridge`. Images for k3d are built on the laptop and never pushed.
6. **The tag is the full commit SHA.** A tag is never moved and `latest` is not used. Images we do not build are pinned to an exact
   version and digest.
7. **The web image belongs to one environment.** Next.js writes the `NEXT_PUBLIC_*` values into the JavaScript at build
   time, so its tag is `<sha>-<environment>`, for example `<sha>-production`. The agent and bridge images are the same
   everywhere. The build stops if a `NEXT_PUBLIC_*` value is missing or wrong.
8. **What is in an image.** Only what it needs to run: no `.env*` file, no secret, no tests. It runs as a normal user, not
   root, with a read-only file system. The agent's image holds `agent_service/prompts/*.md`.
9. **The fake provider never runs in production.** `EXTRACTION_PROVIDER=fake`, `EXTRACTION_FAKE_MARKERS` and
   `WORKFLOW_TIME_SCALE` may appear in the k3d settings only. The bridge runs with `NODE_ENV=production`, so it refuses a
   shorter clock by itself.

### Secrets and settings
10. **No secret is ever in the repository**, in an image, in a build argument, in a log or in a CI artifact. Only names are.
11. **Each part gets only its own.** Each checks its settings at start, and a wrong one is named without its value.

    | Part | Secret | Not secret | Checked in |
    |---|---|---|---|
    | Web, at build | none | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_APP_URL` | `src/lib/env.ts` |
    | Web, running | `REDIS_URL` | `PORT`, `HOSTNAME` (read by Next.js itself) | `src/lib/env.ts` |
    | Agent | `AGENT_SERVICE_TOKEN`, `PROVIDER_API_KEY` | `EXTRACTION_PROVIDER`, `PROVIDER_MODEL`, `AGENT_MAX_PER_MINUTE` (new) | `agent_service/config.py` |
    | Bridge | `SUPABASE_SERVICE_ROLE_KEY`, `AGENT_SERVICE_TOKEN`, `BRIDGE_MAIL_API_KEY` (optional) | `SUPABASE_URL`, `AGENT_SERVICE_URL`, `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `BRIDGE_POLL_MS`, `BRIDGE_RECONCILE_MS`, `BRIDGE_PING_URL` (optional, treat as secret), `BRIDGE_MAIL_FROM`, `BRIDGE_APP_URL`, `BRIDGE_MAIL_DAILY_CAP` (optional, spec 004 rule 25), `BRIDGE_HEARTBEAT_DIR` (new) | `services/bridge/src/config.ts` |
    | Temporal and its job | `POSTGRES_PWD` | `POSTGRES_SEEDS`, `POSTGRES_USER`, `NUM_HISTORY_SHARDS` | Temporal |
    | Temporal's Postgres | `POSTGRES_PASSWORD` (the same value) | `POSTGRES_USER` | Postgres |
    | Redis | `REDIS_PASSWORD` (the one inside `REDIS_URL`) | none | Redis |
    | Collector | named in spec 005 | named in spec 005 | spec 005 |
    | Deploy workflow | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `DEPLOY_SSH_KEY` | `SUPABASE_PROJECT_REF`, `DEPLOY_HOST`, `DEPLOY_HOST_KEY`, the three `NEXT_PUBLIC_*` | the workflow's first step |
    | Backup (spec 011) | `PGPASSWORD`, `SUPABASE_S3_KEY_ID`, `SUPABASE_S3_SECRET`, the destination's key, `BACKUP_PING_URL` | `PGHOST`, `PGPORT`, `PGUSER`, `SUPABASE_S3_URL`, `SUPABASE_S3_REGION`, `BACKUP_TARGET`, `BACKUP_PUBLIC_KEY`, `BACKUP_KEEP_DAYS` | `jobs/backup/lib.sh` |
    | Cleanup workflow (spec 007) | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (unchanged) | `CLEANUP_APPLY` | `jobs/cleanup/env.ts` |

    The web app never gets the service-role key, the agent's address or secret, or Temporal's address. The agent never gets
    a Supabase name.
12. **How they get in.** The operator keeps a file outside the repository on the machine, readable by one user. A script
    makes one Kubernetes secret per part from it. k3s does not encrypt secrets on its disk unless asked, so it is installed with
    `--secrets-encryption`. On k3d the same script invents throwaway values and takes the local Supabase key.
13. **Changing a secret:** change the file, run the script, restart the parts that use it. The agent's token needs agent and
    bridge restarted together; a reading that fails in between is tried again by the workflow.
14. **Real invoices need a paid model plan** (ADR 0006). The free Gemini key may be used only while every invoice is invented.

### Size
15. **Requests and limits.** These are starting values, not measurements. Task T8 measures them on k3d and corrects this table.

    | Part | CPU request | CPU limit | Memory request | Memory limit |
    |---|---|---|---|---|
    | Web | 100m | 1000m | 256 Mi | 512 Mi |
    | Agent | 50m | 500m | 192 Mi | 512 Mi |
    | Bridge | 100m | 500m | 384 Mi | 768 Mi |
    | Temporal | 150m | 1000m | 384 Mi | 1024 Mi |
    | Temporal's Postgres | 50m | 500m | 256 Mi | 512 Mi |
    | Redis | 25m | 100m | 32 Mi | 96 Mi |
    | Collector | 50m | 200m | 96 Mi | 256 Mi |
    | **Together** | **525m** | | **1600 Mi** | **3680 Mi** |

    k3s itself asks for at least 2 cores and 2 GB. So the target is **2 cores and 8 GB**. With 4 GB everything starts
    on paper, but with almost nothing to spare.
16. **Free-tier use.** The bridge asks the database for work all the time. At the default of once a second that is
    about 2.6 million requests a month. If one answer were 1 KB (a guess), that is about half of Supabase's free 5 GB.
    Production starts with `BRIDGE_POLL_MS=5000`. This traffic should also keep a free project from being paused, but
    Supabase does not promise that.

### Health
17. **Health checks.** A check says whether this part is well, never whether another one is. Otherwise an outage at Supabase
    would restart everything.

    | Part | Today | Needed |
    |---|---|---|
    | Agent | `GET /healthz` answers `{"status":"ok"}` without a secret | used as it is, for ready and alive |
    | Web | nothing | new `GET /healthz`: public, checks the settings, calls nobody, `no-store`, answers only `{"status":"ok"}` |
    | Bridge | says `bridge: running` once; stops with code 1 if it cannot start, 2 for wrong settings; `npm run check-settings` | new heartbeat files, see below |
    | Temporal | the server's own gRPC health service | used for ready and alive; to be confirmed in T5 |
    | Postgres, Redis | `pg_isready`, `redis-cli ping` | used as they are |

    **The bridge's heartbeat.** After every round the relay touches the file `alive`, whether or not the round worked, and
    the file `ready` only if it worked. The bridge is restarted if `alive` is older than 3 minutes (a failing relay waits up to
    1 minute between rounds). A release counts as done only when `ready` is fresh. So the bridge still opens no port.

    **Being told.** Already built: with `BRIDGE_PING_URL` set, the bridge calls it about once a minute while its rounds
    work, and a free outside monitor (Healthchecks.io) emails the owner when the calls stop. An engine that is away
    while there is no work to deliver is not noticed this way.

    **Reading at once.** The bridge asks the agent for at most 4 readings at a time; the engine retries the others.
18. **Stopping.** On SIGTERM each part finishes the work in hand. The bridge gets 60 seconds, the web app 30, the agent 50.

### The agent's own limit
19. The agent accepts at most `AGENT_MAX_PER_MINUTE` readings a minute (default 30), counted in memory. Above that it answers 429
    with the existing code `provider_quota` and the detail `rate_limit`, before it reads the file. The bridge already tries
    again later on that code. `/healthz` is never limited. This protects the model bill if the bridge or its token misbehaves.

### Releasing
20. **A release is one commit** on `main` whose CI is green. A person starts it by hand; nothing deploys on merge.
21. **Order:** (a) check settings and that the three images exist; (b) database migrations; (c) agent; (d) bridge; (e) web;
    (f) smoke test. A step that fails stops the release. Each part must be ready before the next one starts.
22. **Migrations come first, so they must fit the version that is still running.** Add first; remove only in a later release,
    when nothing uses the old thing. Migrations go out with `npx supabase db push` and are never undone: a mistake is
    fixed by a new migration.
23. **Backup before a migration.** Supabase's free plan has no automatic backups. Before a release with migrations the operator runs
    the backup of spec 011 once more and waits for `done`. It holds customers' data, so CI never makes or stores it.
24. **The old bridge stops before the new one starts.** Two versions must not work on the same workflows. Uploads go on
    meanwhile, and their work waits in the outbox.
25. **Changing the order of the workflow's steps while approvals wait.** A waiting approval is replayed by the new code. If
    the steps come in another order, it gets stuck (spec 004, "Known and accepted"). CI today replays only histories made
    by the same version. So:
    - each release that changes the workflow keeps sample histories of the version before it, and CI replays them too. They
      hold ids and fixed words only, and come from tests, never from production;
    - a changed order needs the SDK's `patched()`, or the operator waits until no approval is open (up to three times an
      organization's `sla_hours`);
    - a `patched()` branch is removed only when no workflow from before it is left.

### Checking and going back
26. **Smoke test.** On k3d it is the whole path: sign in, upload an invented invoice, see it wait for approval, approve it,
    see it approved. In production it changes nothing: the site answers over HTTPS, shows the SHA that was released,
    `/sign-in` is there, `/healthz` is fine, port 80 redirects, every part is ready, and the agent's, Temporal's and the
    Kubernetes ports do not answer from outside. After the first release the operator also uploads one invented invoice by hand.
27. **Going back** is a release of an earlier SHA without the migration step. It must take less than 10 minutes. It is safe because of
    rule 22. The last five releases' images stay in the registry.
28. **When the bridge cannot go back.** If the newer bridge has already started or moved workflows on a changed step order, the old
    code cannot replay them. Then only web and agent go back, and the bridge is fixed by a new release. The release notes
    of such a change say so before it goes out.
29. **Losing Temporal's data** loses no approval: the facts and deadlines are in Supabase, and the bridge starts a missing
    workflow again (spec 004). So Temporal's Postgres has no backup in this version. T7 proves it.
    After a restore of Supabase (spec 011), start with an empty Temporal too.

## Edge cases
- The machine restarts: k3s starts everything again. Deadlines that passed meanwhile fire once, late.
- Supabase is away or paused: the web app shows errors, nothing restarts, and the bridge waits and carries on.
- Temporal is not up yet when the bridge starts: the bridge stops with code 1 and Kubernetes starts it again.
- Redis is away or restarted: requests go on without limits (ADR 0009). Remembered upload keys are lost.
- The registry is away: what runs goes on. A release stops at step (a).
- A release is started twice: the second one waits for the first.
- A page was open during a release: the browser loads the new version on the next click. A form sent from the old page may have to be sent again.
- The migration worked but a later step failed: the old version goes on with the new database (rule 22).
- The disk is full: Temporal stops and nothing is approved. Spec 005 should warn about it.
- A file of exactly 4 MiB: the ingress must let about 5 MB through, so that the app gives its own clear message.

## Acceptance criteria
1. Given a clean laptop with Docker, k3d, kubectl and local Supabase running, when the developer runs the documented commands (at
   most five), then every part is ready and the site opens.
2. Given a commit on `main` with green CI, then images exist in GHCR under exactly that SHA, and no workflow or manifest uses
   `latest` or an unpinned image.
3. Given a missing or invalid `NEXT_PUBLIC_*` value, then the web image build fails and names it.
4. Given the three images, then none runs as root or holds a `.env` file or a known secret name with a value, and the
   agent's can load its prompts.
5. Given the repository, then every secret of rule 11 appears in manifests and scripts by name only, each part is given only its own
   names, and the guardrails list every allowed file.
6. Given the production settings, then `fake`, `EXTRACTION_FAKE_MARKERS` and `WORKFLOW_TIME_SCALE` are not in them.
7. Given the running cluster, when a pod without permission calls the agent, Temporal, Postgres or Redis, then it gets no
   connection; the bridge listens on no port; only the web app has an ingress.
8. Given any part of ours, then it has CPU and memory requests and limits, and the limits add up to less than the target machine has
   left after k3s.
9. Given a running web app, when `GET /healthz` is called without signing in, then it answers 200 with a fixed body; given wrong
   settings, then it is not 200. It works with Supabase away.
10. Given the agent, then Kubernetes uses `GET /healthz` for both checks.
11. Given a bridge whose relay hangs, then it is restarted; given Supabase or Temporal is away, then it is not restarted but is
    not ready.
12. Given more than `AGENT_MAX_PER_MINUTE` readings in a minute, then the agent answers 429 `provider_quota`, and the workflow
    tries again later.
13. Given a release, then migrations, agent, bridge and web go out in that order, and a failed step stops the rest.
14. Given the database after the new migrations, then the previous release still passes its smoke test.
15. Given a release of the bridge, then the old one has stopped before the new one starts, and an approval waiting meanwhile
    can still be decided.
16. Given histories saved by the previous version, when CI replays them with the new workflow code, then a changed
    step order without `patched()` fails the build.
17. Given the k3d stack, when the smoke test runs, then an invented invoice goes from upload to approved.
18. Given a production release, then the read-only smoke test passes, and fails if the SHA is not the released one or a
    private port answers.
19. Given a bad release, when the operator releases the earlier SHA, then the site runs that version in less than 10 minutes, with
    no migration run.
20. Given Temporal's data is lost while an approval waits, then the approval can still be decided and keeps its deadline.
21. Given a known high-severity problem in a dependency of any of the three parts, then CI reports it and fails.

## Out of scope
- Kubernetes manifests, Dockerfiles and CI code: they come with the tasks, after review.
- Creating the hosted Supabase project, its settings and mail (issue #22, `docs/dev-setup.md`).
- What is measured, dashboards and alerts (spec 005).
- More than one machine, more than one replica, automatic scaling, releases without any interruption.
- A staging environment and previews for each pull request.
- Automatic release on merge.
- Changing the cleanup job: it stays a scheduled GitHub Actions run (spec 007).

## Open questions
1. **Where does the web app run?** Recommended: in the cluster (ADR 0013, proposed).
2. **Which machine?** Needed: 2 cores, 8 GB. Two candidates, pages read on 2027-01-01. Oracle's Always Free ARM machine has
   2 cores and 12 GB for nothing, but Oracle may take back idle machines and may have none free
   (https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm). Hetzner's cheapest shared servers start at 5.49
   EUR a month without VAT; which size that buys was not verified (https://www.hetzner.com/cloud/). Recommended: a
   paid small server for real customers, Oracle for a demo. ARM needs ARM images, so this is decided before T3.
3. **Are the images public or private?** The container registry is free for both today, and GitHub promises a month's
   notice before that changes (https://docs.github.com/en/billing/concepts/product-billing/github-packages). Recommended:
   private; the machine then needs a read-only registry token.
4. **How does CI reach the machine?** Recommended: SSH with a key that may only run the release script. The other way, a program in
   the cluster that fetches releases, costs memory.
5. **May CI hold the database password for migrations?** Recommended: yes, in a GitHub environment that only `main` can use. The other
   way is that the operator runs `db push` by hand before each release.
6. **Which domain**, and who renews it?
7. **Is a short interruption of approvals at each release acceptable?** Recommended: yes (rule 25). Uploads are not affected.
