# Releasing

For the operator. The rules behind this are in `docs/specs/006-deployment/spec.md`. Not done on a real server yet: correct this file
during the first release (006 T10). The first one is a free demo without a domain: `docs/demo-server.md` says what is different.

## A release
1. Choose a commit on `main` with green CI, also `Publish images`. Note its 40 characters.
2. Does it have new migrations? Run the backup once more (Coolify, Scheduled Tasks, **Execute now**) and wait for `done`. Then `npx supabase db push --remote` from that commit. Stop here if it fails: the running
   version is unchanged.
3. In Coolify, open the application. Set the commit in its Git settings, and press Deploy. The site is away for a few minutes.
4. Every part must become healthy. `temporal-schema` and `temporal-namespace` end with code 0.
5. From your own computer, not from the server: `node deploy/smoke.ts --url https://<domain> --sha <commit>`

**Going back:** steps 3 to 5 with the earlier commit. Never undo a migration. If the release changed the order of the workflow's steps, do not
go back: fix it with a new release (spec rule 28).

**Changing a secret:** change it in Coolify, then steps 3 to 5 with the same commit. One is different: `TEMPORAL_DB_PASSWORD` is stored in Temporal's
database. First run `docker exec -it <temporal-db container> psql -U temporal -c '\password temporal'` and type the new one, then change it in Coolify and deploy.

## Setting up the server
1. Finish issue #22: hosted Supabase project, Site URL, redirect URLs, SMTP, `npx supabase db push --remote`. Set the repository variables
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `NEXT_PUBLIC_APP_URL` in GitHub (they are public), and let `main` build once more.
2. Server: Ubuntu LTS, security updates on, SSH with keys only. Point two names to it: one for the site, one for Coolify.
3. Firewall, at the cloud provider and not only on the server: 80 and 443 for everyone, 22, and 8000 for your own address for now.
4. Install Coolify as in https://coolify.io/docs/start-with-self-hosted. Open the page at once and register: the first visitor becomes the administrator.
5. Secure it: turn on two-factor sign-in, give the dashboard its `https://` name, then close 8000 (6001 and 6002 stay closed). Leave the API off. Turn on its own
   backup, and keep the `APP_KEY` from `/data/coolify/source/.env` in a password manager.
6. Keep containers away from the cloud's metadata: `iptables -I DOCKER-USER -d 169.254.169.254 -p tcp --dport 80 -j DROP`, and make it
   survive a restart. Only port 80: on Oracle the same address also answers name lookups, and without those nothing reaches Supabase.
7. Registry: in GitHub make a token with `read:packages` only and an end date. On the server, as the user Coolify uses:
   `docker login ghcr.io --username <name> --password-stdin`. Note the end date: after it, deployments fail.
8. New application from this repository, build strategy Compose, Base Directory `/`, Docker Compose Location `/deploy/compose.yaml`.
   In Advanced:
   - **Compose deployment: Raw (deploy file as-is).** Without it every container gets every secret.
   - **Stop grace period: 60 seconds.** Coolify ignores the times in the file and gives every part 30, too short for a reading in progress.
   - Auto deploy: Manual deployments only. Preview deployments: off.
   - Give it no domain in Coolify. `APP_DOMAIN` and the labels in the file do that.
9. Environment variables: the names in `deploy/.env.example`. Lock the secret ones. Make the passwords and the agent's token with `openssl rand -hex 32`.
10. Release, as above.
11. Look inside, once and after every change in Advanced:
    - `docker exec <bridge container> node -e "require('dns').lookup('supabase.com', (e) => console.log(e ? 'no names' : 'fine'))"` says `fine`.
    - `docker exec <web container> env` shows no `SERVICE_ROLE`, no `AGENT_SERVICE_TOKEN` and no `PROVIDER_API_KEY`.
    - `docker network inspect <application id>` lists the web app and `coolify-proxy` only.
12. Upload one invented invoice and approve it.
13. Make a check at healthchecks.io, set `BRIDGE_PING_URL`, deploy, and see that an email comes when the bridge is stopped.
14. Backup: make the key, fill in its settings and add the nightly task, as `jobs/backup/README.md` says. Restore one copy before the first customer.
15. Email reminders, if you want them: `services/bridge/README.md`, "Switch on email reminders".
