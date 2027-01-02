# ADR 0014: Coolify and Docker Compose instead of Kubernetes

- Status: accepted
- Date: 2027-01-02

## Context
Spec 006 first planned k3d on a laptop and k3s on a server. That gives network policies and controlled restarts, but one person has
to run it: manifests in three variants, a secrets script, a release workflow with an SSH key, and k3s itself, for one container of each part on one
machine. The owner wants a page where a release can be started and looked at, on a free server.

Supabase stays hosted in every option.

## Options considered
1. **k3s, as planned.** For: network policies also limit ports, probes restart a part that hangs, parts are replaced one by one. Against: the
   most to learn, keep updated and get wrong. Most of it is for clusters, and this is one machine.
2. **Docker Compose by hand over SSH.** For: nothing else to install or trust. Against: certificates, proxy, logs and a place for secrets are
   ours to build.
3. **Coolify with Docker Compose.** Free and self-hosted, on amd64 and arm64. For: proxy with certificates, logs, scheduled tasks, secrets and a deploy button. The same
   Compose file runs on a laptop without it. Against: a web page that can do everything on the server; it needs about 2 GB itself; it rewrites
   Compose files unless told not to.

## Decision
Option 3, on one server: Oracle's Always Free ARM server (2 cores, 12 GB) for a demo, a small paid server for real customers. GitHub Actions builds
the images for both processors. A person starts each release.

Coolify runs our file in **raw mode**. In its normal mode every container gets all variables, secrets included, and all containers join one network
(read in its source on 2027-01-02; its documentation does not say so). That would put the service-role key into the web app's container, against the
constitution and ADR 0007.

## What is lost, and what replaces it
| Kubernetes gave | Now |
|---|---|
| Network policies | One network for each pair that must talk, without internet where none is needed. Weaker: no limit on ports or addresses for the parts with internet |
| A probe that restarts a part that hangs | Docker does not. The bridge's own health check ends it, and it is started again. The web app, if it hangs, is only taken out of the proxy |
| Parts replaced one after the other | Everything stops and starts. A few minutes away per release |
| Secrets as objects, encrypted on disk | Coolify keeps them encrypted in its database and writes them in plain text to a file on the server when it deploys |
| A release as code, with an SSH key in CI | A list for a person (`docs/release.md`). CI has no way in |

## Consequences
- Less to run, and one file says what runs.
- **The dashboard is the most valuable door.** HTTPS, two-factor sign-in, one user, API off, its first ports closed. Whoever gets in has the service-role key.
- **Raw mode must stay on.** `docs/release.md` has the check. Proxy labels are ours to maintain.
- We rely on some behaviour that only Coolify's source shows (plan, "What Coolify does"). Read it again before updating Coolify, and update it by hand.
- **Oracle may take an idle free server back**: when for 7 days CPU, network and memory are all under 20%. It may also have none free
  (https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm, read 2027-01-02). So no customer depends on it.
- **The way out:** `deploy/compose.yaml` is plain Docker Compose. Without Coolify it needs two values that Coolify sets, a Traefik on the named network,
  and a file with the variables. Another server is a new installation and a release: only Temporal's volume is on the old one, and losing it loses no approval.
- Images, health checks, limits and the order of migrations would also serve Kubernetes, if more than one machine is ever needed.
