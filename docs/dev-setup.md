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

Useful local URLs once `db:start` is running:
- API: http://127.0.0.1:54321
- Studio (DB UI): http://127.0.0.1:54323
- Mailpit (test inbox for magic-link emails): http://127.0.0.1:54324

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

The extraction integration tests start the real agent service by themselves (with the fake provider, on a free port,
with a random secret), so they need its Python packages once:
```bash
cd services/agents && python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt
```
The tests use `services/agents/.venv/bin/python` when it exists, else `python3`; set `AGENT_PYTHON` to use another
interpreter. One test makes a run look six minutes old with `docker exec supabase_db_invoice psql ...` (no app role can
write that table), so the local stack must be the one from `npm run db:start` in this project.

To run the app against a local agent (the "Read this invoice" button on the invoice page), start the agent as described in `services/agents/README.md`
and put `AGENT_SERVICE_URL` (for example `http://127.0.0.1:8001`) and the same `AGENT_SERVICE_TOKEN` (at least 32
characters) in `.env.local`. The agent itself needs `EXTRACTION_PROVIDER` (`fake` for local work; there is no default) in
its own environment. Both app variables are server-only; leave them blank and extraction reports the agent as unavailable.

End-to-end tests need browsers once: `npx playwright install chromium`, then `npm run test:e2e`. Playwright starts the
agent (fake provider, port 8787, a throwaway token written in `playwright.config.ts`) and the app by itself, and gives
the app the matching `AGENT_SERVICE_URL` and `AGENT_SERVICE_TOKEN`. If you already have `npm run dev` on port 3000 it is
reused, and then it needs those same two values in `.env.local` for the extraction tests. The fake provider is steered
(only when the agent is started with `EXTRACTION_FAKE_MARKERS=1`, which Playwright does) by a PDF comment line (the list is in `services/agents/README.md`) so tests can reach every outcome without a model.

### The bridge service (spec 004)
Its own package with its own checks, and it needs Node 22.18 or newer. The tests of the whole approval workflow also need the
[Temporal CLI](https://github.com/temporalio/cli/releases) 1.11: see `services/bridge/README.md`.

Sign-in emails in local development appear in Mailpit (http://127.0.0.1:54324). The e2e tests read
them from its API, so `npm run db:start` must be running first.

## Branch protection on GitHub (issue #21)
`main` is protected by the repository ruleset "Protect main" (Settings > Rules > Rulesets), active on the default
branch:
- every change arrives through a pull request: direct pushes, force pushes and deleting `main` are blocked;
- these status checks must pass before merging, under these exact names: `Spec and docs check`,
  `Lint, typecheck, test`, `Database tests`, `End-to-end tests`.

Three more CI checks run on every pull request but are not required yet; the repository owner can add them to the
ruleset: `Agent service (Python)`, `Bridge service (TypeScript)` and `Approval workflow (Temporal)`. The last one holds the
bridge's tests against the real database, so look at it before merging anything that touches the bridge or its functions. A renamed CI job needs the same name changed in the ruleset, or merging is blocked.
Only a repository admin can change these settings.

One-off failure on record: `Database tests` once failed at `Start local Supabase` because a slow runner timed out
pulling images before any test ran (spec 002). A re-run passed; the job now retries the start a few times. If it
fails there again, re-run the job before debugging the code.

## Request limits (spec 008)
Uploads and extraction starts are rate limited per person and per organization when `REDIS_URL` is set (server-only,
in `.env.local`). Without it nothing is rate limited and the database limits still apply; the browser tests run this
way. The limits' integration tests need a Redis:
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

## Hosted Supabase project (when you deploy)
Local development never touches a hosted project. Before pointing a deployed app at one:
1. Use a project dedicated to this app (not one that holds other data).
2. Push the schema: `npx supabase link --project-ref <ref>` then `npx supabase db push`.
3. In the dashboard, Authentication settings: set **Site URL** to the app's URL, add the app URL
   (with `/**`) to **Redirect URLs**, and keep **Confirm email** turned **on**.
4. Configure custom SMTP before real users sign in; the built-in mailer is heavily rate limited.
5. Put the project URL and publishable key in the host's environment variables
   (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_APP_URL`).
   Never commit them, and never use the secret/service-role key in the web app.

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
