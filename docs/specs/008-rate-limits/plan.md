# 008 Plan

## Approach
A `limits` feature: a pure service (`checkLimits`, `withIdempotency`) over a five-call `LimitStore` interface, a Redis
store, and the upload and extraction actions wrapped as: idempotency first, then limits, then the existing service.
Fail open everywhere a store call fails. Key trade-off: one standard client (`redis`) works with Upstash, a local
Docker Redis and an in-cluster Redis alike (ADR 0009), at the cost of a TCP connection per server instance.

## Data
No database change. Redis keys:
- `rl:<action>:user:<userId>` and `rl:<action>:org:<orgId>`: sorted sets of hit ids scored by time, trimmed to the
  window and expiring with it (`ZREMRANGEBYSCORE`, `ZADD`, `ZCARD`, `PEXPIRE` in one `MULTI`).
- `idem:<action>:<orgId>:<userId>:<key>`: `pending` (set with `NX`), then the JSON answer, 10-minute expiry.

## Contracts
- `REDIS_URL` (optional, `redis://` or `rediss://`) in the server environment (`getServerEnv`).
- Form field `idempotencyKey` (UUID) on the upload and extraction forms.
- Log events `rate_limited` (action, scope, organization) and `rate_limit_unavailable` (action).

## Components touched
- New: `src/features/limits/{policy,schema,service,store,messages}.ts`, unit and integration tests.
- `features/invoices/actions.ts`, `features/extractions/actions.ts`, the upload and extraction forms.
- `src/lib/env.ts`, `src/lib/log.ts`, `.env.example`, guardrails, CI (a Redis service for the integration step only).

## Testing
- Unit (`service.test.ts`, in-memory store): AC 1, 2, 3, 4, key scoping, expiry, tampered answers.
- Integration (`limits.int.test.ts`, real Redis and Supabase): AC 1, 2, 3 (one invoice for a repeated upload),
  simultaneous requests, AC 4 with an unreachable Redis.
- pgTAP and existing integration tests: AC 5. Guardrails: AC 6.

## Risks and rollback
- A Redis outage removes the burst protection, not the database caps (by design). Rollback: unset `REDIS_URL`.
- Upstash free-tier command limits: each upload or start costs about 3 to 6 commands; check the current quota before
  deploying (spec 006 / #22).
