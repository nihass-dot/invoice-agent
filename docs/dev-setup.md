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
(only when the agent is started with `EXTRACTION_FAKE_MARKERS=1`, which Playwright does) by a PDF comment line (`% fake:hostile`, `% fake:negative`, `% fake:unavailable`, `% fake:quota`) so tests can
reach every outcome without a model.

Sign-in emails in local development appear in Mailpit (http://127.0.0.1:54324). The e2e tests read
them from its API, so `npm run db:start` must be running first.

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
