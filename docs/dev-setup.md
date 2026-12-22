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

End-to-end tests need browsers once: `npx playwright install chromium`, then `npm run test:e2e`.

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
