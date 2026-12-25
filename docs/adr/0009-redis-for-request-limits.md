# ADR 0009: One Redis client for request limits and idempotency keys, failing open

- Status: accepted (decided by the repository owner on 2026-12-25, issue #23)
- Date: 2026-12-25

## Context
Spec 008 adds per-person and per-organization request limits and idempotency keys. They need a fast shared counter
store across server instances. The architecture names Redis (Upstash free tier or in-cluster). The web app may run on
Vercel (serverless) or in k3d/k3s.

## Options considered
1. **The `redis` package (node-redis) with any Redis through `REDIS_URL`.** Works with Upstash over TLS
   (`rediss://`), a local Docker Redis for development and CI, and an in-cluster Redis. One dependency. Con: a TCP
   connection per server instance.
2. **Upstash's REST client and rate-limit library.** Best on serverless, but two vendor dependencies, and local
   development and CI need an extra HTTP proxy container.
3. **Counters in Postgres.** No new service, but adds write load to the free-tier database on every request and does
   not fit short windows well.

## Decision
Use option 1: the `redis` package (added as a dependency for this) behind a small `LimitStore` interface in
`src/features/limits/store.ts`, the only file that talks to Redis. When Redis is unreachable or slower than 500 ms,
requests go ahead without the check (fail open) and the failure is logged: the database limits remain the hard caps.

## Consequences
- No vendor lock-in: switching between Upstash and an in-cluster Redis is a `REDIS_URL` change.
- A Redis outage removes burst protection but never blocks uploads or readings.
- Redis must never become an authorization source (spec 008 rule 6).
- Watch Upstash's free-tier command limits before deploying (about 3 to 6 commands per limited request).
