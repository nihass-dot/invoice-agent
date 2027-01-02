# Local development setup

## Prerequisites
Node 22, npm, Docker (running).

## First run
```bash
npm install
npm run db:start          # starts local Supabase in Docker (first run downloads images)
cp .env.example .env.local
# put the PUBLISHABLE_KEY printed by `npx supabase status -o json` into .env.local
npm run dev               # http://localhost:3000
```

`npm run demo:env` does the two `.env.local` lines for you, and `npm run demo:seed` adds a demo organization with people and
invoices to the local stack: see `docs/demo.md`.

Useful local URLs once `db:start` is running:
- API: http://127.0.0.1:54321
- Studio (DB UI): http://127.0.0.1:54323
- Mailpit (test inbox for sign-in emails): http://127.0.0.1:54324

## Checks (same as CI)
```bash
npm run lint && npm run typecheck && npm test && npm run build
```
Integration tests (real Supabase, real signed-in users) need `npm run db:start` running:
`npm run test:integration`. The local auth rate limits (`sign_in_sign_ups`, `token_verifications`) are raised in
`supabase/config.jsonc` because the test suites create many users within minutes.

### The agent service (spec 003)
**Never send real customers' invoices through the Gemini free tier.** Google may use what a free key receives to improve its
products and people may read it (ADR 0006). Use invented invoices only; a deployment that handles real invoices needs a
paid tier with no-training terms (or another provider). Nothing in the code can check this for you.

The bridge's integration tests and the browser tests start the real agent service by themselves (with the fake provider),
so they need its Python packages once:
```bash
cd services/agents && python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt
```
The tests use `services/agents/.venv/bin/python` when it exists, else `python3`; set `AGENT_PYTHON` to use another
interpreter. Some tests change rows that no app role can write with `docker exec supabase_db_invoice psql ...`, so the local
stack must be the one from `npm run db:start` in this project.

The web app does not know the agent service. Only the bridge calls it (ADR 0007).

End-to-end tests need three things once: `npx playwright install chromium`, `npm ci` in `services/bridge`, and the
[Temporal CLI](https://github.com/temporalio/cli/releases) 1.11 on the PATH. Then run `npm run test:e2e`. Playwright starts the
app and the agent service (fake provider, port 8787, a throwaway token) by itself. If you already have `npm run dev` on port
3000 it is reused. `e2e/workflow.spec.ts` runs last and starts Temporal and the bridge itself: stop a bridge of your own
first, or both take each other's work. The fake provider is steered (only when the agent is started with
`EXTRACTION_FAKE_MARKERS=1`) by a PDF comment line; the list is in `services/agents/README.md`.

### The bridge service (spec 004)
Its own package with its own checks, and it needs Node 22.18 or newer. The tests of the whole approval workflow also need the
[Temporal CLI](https://github.com/temporalio/cli/releases) 1.11: see `services/bridge/README.md`.

### The whole approval path (spec 004)
An upload is read, checked by the rules and sent to a person only while these run. Without them the app works, and new
invoices stay "Waiting to start" until they do. Start `npm run db:start` and `npm run dev`, then three more terminals:

1. The workflow engine. `--db-filename` keeps waiting approvals when you stop it:
   ```bash
   temporal server start-dev --ip 127.0.0.1 --db-filename temporal-local.db
   ```
2. The agent service, in `services/agents` with its virtualenv active (`fake` answers without a model):
   ```bash
   export AGENT_SERVICE_TOKEN=local-only-agent-token-0123456789abcdef
   export EXTRACTION_PROVIDER=fake
   uvicorn --factory agent_service.main:create_app --host 127.0.0.1 --port 8001
   ```
3. The bridge, in `services/bridge` after `npm ci`. The key is the local stack's `SERVICE_ROLE_KEY`; set it in this terminal
   only, never in `.env.local`:
   ```bash
   export SUPABASE_URL=http://127.0.0.1:54321
   export SUPABASE_SERVICE_ROLE_KEY="$(npx supabase status -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).SERVICE_ROLE_KEY))')"
   export AGENT_SERVICE_URL=http://127.0.0.1:8001
   export AGENT_SERVICE_TOKEN=local-only-agent-token-0123456789abcdef
   export TEMPORAL_ADDRESS=127.0.0.1:7233
   npm start
   ```
It says `bridge: running`. Upload an invoice and reload its page after a few seconds: "Waiting for approval". The engine's own
page is at http://127.0.0.1:8233. To see deadlines pass without waiting two days, also set `WORKFLOW_TIME_SCALE=0.001` (an
hour becomes 3.6 seconds). In PowerShell, write `$env:NAME = "value"` instead of `export NAME=value`.

Sign-in emails in local development appear in Mailpit (http://127.0.0.1:54324). The e2e tests read
them from its API, so `npm run db:start` must be running first.

## The whole stack in containers (spec 006)
The same containers as on the server, with the fake provider and the local Supabase stack. Needs about 4 GB of memory for Docker. Stop `npm run dev`
and a locally started bridge first: the site uses port 3000, and two bridges would share the work.
```bash
npm run db:start
node deploy/local.ts up                     # builds the last commit, not uncommitted changes; the first time takes minutes
node deploy/smoke.ts --url http://localhost:3000 --sha "$(git rev-parse HEAD)" --full
npx playwright test --config deploy/playwright.config.ts --project scenarios   # networks, a release, lost engine data; takes several minutes
node deploy/local.ts down                   # stops it and deletes its data; Supabase is not touched
```
`again` is `up` without deleting the workflow engine's data. `up <commit>` starts an earlier commit, for example the running release against a database with new migrations. The full smoke test needs
`npx playwright install chromium` once. On Linux, add `127.0.0.1 host.docker.internal` to `/etc/hosts` first; `up` stops and says so when it is missing.
To look at it: `docker compose --project-name approval-desk-local ps --all`, and `logs <part>`.

Releasing to a server: `docs/release.md`.

## Branch protection on GitHub (issue #21)
`main` is protected by the repository ruleset "Protect main" (Settings > Rules > Rulesets), active on the default
branch:
- every change arrives through a pull request: direct pushes, force pushes and deleting `main` are blocked;
- these status checks must pass before merging, under these exact names: `Spec and docs check`,
  `Lint, typecheck, test`, `Database tests`, `End-to-end tests`.

More CI checks run on every pull request but are not required yet; the repository owner can add them to the
ruleset: `Agent service (Python)`, `Bridge service (TypeScript)` and `Approval workflow (Temporal)`. Later also `Dependency scan / Scan`,
`Images (amd64)`, `Images (arm64)` and `Deployment (Compose)`. `Approval workflow (Temporal)` holds the
bridge's tests against the real database, so look at it before merging anything that touches the bridge or its functions. A renamed CI job needs the same name changed in the ruleset, or merging is blocked.
Only a repository admin can change these settings.

One-off failure on record: `Database tests` once failed at `Start local Supabase` because a slow runner timed out
pulling images before any test ran (spec 002). A re-run passed; the job now retries the start a few times. If it
fails there again, re-run the job before debugging the code.

## Request limits (spec 008)
Uploads and extraction starts are rate limited per person and per organization when `REDIS_URL` is set (server-only,
in `.env.local`). Without it nothing is rate limited and the database limits still apply; the browser tests run this
way. `CLIENT_ADDRESS_HEADER` adds sign-in limits per visitor address behind a proxy; leave it unset locally. The limits' integration
tests need a Redis:
```bash
docker run -d --name redis-local -p 6379:6379 redis:7-alpine
REDIS_URL=redis://127.0.0.1:6379 npm run test:integration
```

## Cleanup job (spec 007)
A daily job removes stale uploads and orphaned files (`jobs/cleanup/`). It is the only code that uses the Supabase
service-role key, read from its own environment, never from `.env.local`. Against the local stack:
```bash
export SUPABASE_URL=http://127.0.0.1:54321
export SUPABASE_SERVICE_ROLE_KEY="$(npx supabase status -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).SERVICE_ROLE_KEY))')"
node jobs/cleanup/run.ts                    # dry run: lists what it would remove
node jobs/cleanup/run.ts --apply            # removes debris older than 24 hours
node jobs/cleanup/run.ts --grace-hours 0    # local stack only: no grace period
```
`npm run test:integration` needs the same `SUPABASE_SERVICE_ROLE_KEY` exported for the cleanup tests. Do not put it in
`.env.local`.

In GitHub the workflow `Cleanup` runs daily at 03:17 UTC and by hand (Actions > Cleanup > Run workflow). It needs the
repository secrets `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` of the hosted project (Settings > Secrets and
variables > Actions); without them it skips with a notice. It only lists what it would remove until the repository
variable `CLEANUP_APPLY` is set to `true`. To stop it removing anything, change that variable or disable the workflow.

## Backup (spec 011)
How to take one, run it every night and restore it: `jobs/backup/README.md`. `bash jobs/backup/test/run.sh` tests it and **erases the local database**.

## Hosted Supabase project (when you deploy)
Local development never touches a hosted project. Before pointing a deployed app at one:
1. Use a project dedicated to this app (not one that holds other data).
2. Push the schema: `npx supabase link --project-ref <ref>` then `npx supabase db push --remote`.
   Without `--remote` it means the local database. Look first: `--dry-run --remote` names the project and the migrations.
3. Configure custom SMTP (Authentication > Emails). The built-in mailer sends 2 emails an hour, and a free project created
   on or after 3 June 2026 cannot change its email templates without custom SMTP.
4. Do the steps under "Sign-in settings of the hosted project" below, in that order.
5. Put the project URL, the publishable key and the site's address in the repository variables on GitHub
   (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_APP_URL`): they go into the web image when it is
   built. Never commit them, and never use the secret/service-role key in the web app. The rest: `docs/release.md`.

### Sign-in settings of the hosted project
Local settings live in `supabase/config.jsonc`; a hosted project needs them by hand, in the dashboard under Authentication.
Do not copy the local rate limits: they are raised for the tests.

1. **URL Configuration:** set **Site URL** to the app's address without a slash at the end (the emails build their link from
   it), and add the address with `/**` to **Redirect URLs**.
2. **Sign In / Providers:** keep **Confirm email** on. In **Email**, set **Email OTP expiration** to `900` seconds (the
   emails say 15 minutes) and the OTP length to `8` if you can live with a longer code: it makes guessing 100 times
   harder than 6, and the sign-in page accepts both. Leave the minimum password length alone: every first email sign-in
   also creates a random password of 33 characters, and a higher minimum would break it.
3. **Email Templates:** deploy the app first, because the new link needs its page `/auth/confirm`. Then:
   - **Confirm sign up:** subject `Confirm your email for Approval Desk`, body: all of `supabase/templates/confirmation.html`.
   - **Magic link or OTP:** subject `Sign in to Approval Desk`, body: all of `supabase/templates/magic-link.html`.
   Until this is done, emails have Supabase's own link only: no code, and a mail scanner can use the link up.
4. **Hooks:** after `npx supabase db push --remote`, add a **Custom Access Token** hook, type Postgres, schema `auth_hooks`, function
   `refuse_passwords`. This is what switches passwords off; Supabase has no other switch for it. If the function is missing
   or the hook points elsewhere, nobody can sign in, so sign in once right after saving.
5. **Rate Limits:** everybody's sign-ins come from the server's one address. Start with these and raise them when people
   see "Too many" without reason:

   | Setting | Default | Set to | Why |
   |---|---|---|---|
   | Emails sent per hour (whole project) | 30 with custom SMTP | the sign-ins you expect, below your mail provider's limit | one email per sign-in |
   | Sign-ups and sign-ins per 5 minutes and address | 30 | 100 | all customers share it |
   | Token verifications per 5 minutes and address | 30 | 60 | shared too, but it is also what slows down guessing, so keep it low |
   | Token refreshes per 5 minutes and address | 150 | 600 | each signed-in person refreshes about once an hour |

   Leave **IP address forwarding** off: it works only with a secret key, which the web app must not have.
   The sign-in link's address holds a token that works until it is used or 15 minutes old. Do not write query strings of
   `/auth/confirm` to the proxy's access log (Traefik's access log is off unless it is switched on).
6. **In the app's environment** set `REDIS_URL`, and `CLIENT_ADDRESS_HEADER=x-real-ip` when it runs behind Coolify's Traefik
   and its port cannot be reached around the proxy. Behind Cloudflare that header would name Cloudflare: use
   `cf-connecting-ip` instead, and only if the server accepts traffic from Cloudflare alone.

To check passwords on the hosted project, with an address of your own that has no account yet: sign up through the API
(`POST <project>/auth/v1/signup` with `email` and `password`), confirm with the email, then try
`POST <project>/auth/v1/token?grant_type=password`. The answer must be 403 "Passwords are not used here".

## Troubleshooting

**`db:start` fails with "all predefined address pools have been fully subnetted"**
Docker ran out of default networks (about 31), usually from many old Compose projects.
Either remove networks you no longer need (`docker network ls`, then `docker network rm <name>`),
or give this project its own network outside Docker's pool before starting:
```bash
docker network create --subnet 10.250.0.0/24 \
  --label com.supabase.cli.project=invoice --label com.docker.compose.project=invoice \
  supabase_network_invoice
```
Pick a subnet that is free on your machine (`ip route`). `supabase stop` may remove this network;
recreate it before the next start if so.

**Never commit `.env.local`.** It is git-ignored. Only `.env.example` is tracked.
