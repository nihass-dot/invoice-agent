# ADR 0013: The web app runs on our own server, next to the services it depends on

- Status: accepted (2027-01-02; the server runs Coolify instead of k3s, ADR 0014)
- Date: 2027-01-01, revised 2027-01-02

## Context
Spec 006 deploys Approval Desk. Supabase stays hosted (issue #22). Some parts need a long-running machine whatever we
choose here: the bridge (ADR 0007), Temporal with its own Postgres (ADR 0003) and the agent service (ADR 0005). None of them
may be reachable from the internet, and Temporal Cloud is not free. So there will be one small server.

The open question is the web app: on a web host, or on that same machine? It needs Next.js 16 with Cache Components,
`src/proxy.ts`, and a server action that accepts a 4 MiB file (`bodySizeLimit: "4.5mb"`). Since spec 004 T10 no web
request waits for the model, so long function times no longer matter. The web app calls Supabase and Redis, nothing else.

The product is meant for businesses, so a plan that forbids commercial use fits a demo only.

## Options considered
Limits were read on 2027-01-01 from the pages in the table below. They change: read them again before relying on them.

1. **Vercel.**
   - For: made for Next.js, no server to look after, TLS and a CDN included, a preview for each pull request. Hobby
     functions may run 300 seconds, far more than we need.
   - Against: Hobby may not be used commercially. Pro is $20 per developer seat each month. Requests stop at
     4.5 MB (a 20 MiB beta needs Pro memory), so a 4 MiB file just fits and the limit cannot grow. Redis must be
     reachable from Vercel, so it has to be Upstash and not the private one on the server. The telemetry collector would
     need a public address, or the web app would send to Grafana by itself. Two ways to deploy and roll back.
2. **Cloudflare Workers** (Cloudflare points full-stack Next.js to Workers; Pages is for static exports, so Pages is out).
   - For: 100 MB request bodies on a free domain plan, no commercial-use rule found on the pages read, $5 a month when paid.
   - Against: the free plan gives 10 ms of CPU time per request, which is little for server rendering (not measured). Next.js
     does not run as it is: it needs an adapter. Cloudflare recommends vinext, a reimplementation of the Next.js API; its own
     compatibility page shows gaps in Cache Components and partial prerendering tests, against 16.2 and 16.4 and not our 16.5.
     OpenNext supports Next.js 16, but calls `proxy.ts` support experimental, and our sign-in guard is in that file.
     The same Redis and collector problem as Vercel.
3. **On that server**, as one more container.
   - For: the machine is needed anyway, so no second bill. Plain Node is a documented way to run Next.js, with Cache
     Components. Redis and the collector stay private. One way to build, deploy, check and roll back. The
     body limit is ours. A laptop runs the same containers.
   - Against: we look after TLS, updates and the firewall. No CDN. One machine is one point of failure: if it stops, the
     site stops. The web app shares memory with Temporal. No preview per pull request.

| Fact | Value | Source (read 2027-01-01) |
|---|---|---|
| Vercel request body | 4.5 MB; 20 MiB in beta, needs the 4 GB memory of Pro or Enterprise | https://vercel.com/docs/functions/limitations |
| Vercel Hobby function time | 300 s, default and maximum | https://vercel.com/docs/functions/limitations |
| Vercel Hobby use | "personal or non-commercial use"; the terms do not define "commercial" | https://vercel.com/legal/terms |
| Vercel Hobby usage, Pro price | 1,000,000 function calls and 4 CPU hours a month; Pro $20 per developer seat | https://vercel.com/docs/plans/hobby |
| Cloudflare Workers Free | 100,000 requests a day, 10 ms CPU per request, 128 MB memory, 64 MiB worker | https://developers.cloudflare.com/workers/platform/limits/ |
| Cloudflare request body | 100 MB on Free and Pro domain plans | https://developers.cloudflare.com/workers/platform/limits/ |
| Cloudflare Workers Paid | from $5 a month | https://developers.cloudflare.com/workers/platform/pricing/ |
| Next.js on Cloudflare | vinext on Workers recommended | https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/ |
| Next.js on Cloudflare Pages | static exports only | https://developers.cloudflare.com/pages/framework-guides/nextjs/ |
| vinext compatibility | most Cache Components tests pass, several partial prerendering tests skipped or failed (only part of the page was read) | https://vinext.dev/compatibility |
| OpenNext on Cloudflare | Next.js 16 supported, `proxy.ts` experimental | https://opennext.js.org/cloudflare |
| Self-hosted Next.js | Node or Docker, a reverse proxy in front, Cache Components work | https://nextjs.org/docs/app/guides/self-hosting |
| Coolify minimum | 2 cores, 2 GB memory, 10 GB disk, without our containers; amd64 or arm64 | https://coolify.io/docs/start-with-self-hosted (read 2027-01-02) |
| Oracle Always Free ARM | 2 cores, 12 GB memory; idle servers may be taken back | https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm (read 2027-01-02) |
| Supabase Free | 500 MB database, 1 GB files, 5 GB egress plus 5 GB cached, 2 active projects, no automatic backups | https://supabase.com/pricing |
| Supabase Free sign-in | 50,000 users a month; the built-in mailer sends 2 emails an hour, own SMTP allowed; the Custom Access Token hook is included | https://supabase.com/docs/guides/auth/rate-limits, https://supabase.com/docs/guides/auth/auth-hooks (read 2027-01-02) |
| Supabase Free S3 connection | the pages do not say; the backup needs it, so look in the dashboard under Storage, S3 | https://supabase.com/docs/guides/storage/s3/authentication (read 2027-01-02) |
| Grafana Cloud Free | 10,000 series, 50 GB of logs and 50 GB of traces a month, kept 14 days, 3 users | https://grafana.com/pricing/ (read 2027-01-02) |
| Backblaze B2 | 10 GB free; downloads free up to 3 times what is stored | https://www.backblaze.com/cloud-storage/pricing (read 2027-01-02) |
| Supabase Free pausing | after low activity for 7 days; can be resumed for 1 year | https://supabase.com/docs/guides/platform/free-project-pausing |

## Decision
Option 3: the web app is one container on the same server, behind the proxy that Coolify brings. Only the web app gets a
public address.

If the machine turns out too small or too fragile for the site, the fallback is Vercel Pro with Upstash. That is a new
decision, because it costs money and changes where telemetry goes.

## Consequences
- One pipeline and one place to look. The rest of the stack does not know where the web app runs, so moving it later is a
  new build target, not a rewrite.
- The code must stay free of anything that only one web host offers.
- TLS, firewall, system updates and restarts are our work. Spec 006 says how.
- The site is down while the machine is down. Uploaded invoices are safe in Supabase, and waiting approvals carry on
  when it is back (spec 004).
- One container only. Two would need a shared Next.js cache, which we do not have.
- `NEXT_PUBLIC_*` values are written into the JavaScript at build time. So the web image belongs to one environment.
- Watch: memory on the machine, Supabase egress (the bridge asks for work all the time), and whether users far away find the site slow.
- Not verified: how much CPU time our pages use on Workers, and how the "non-commercial" rule would be read for a free beta.
