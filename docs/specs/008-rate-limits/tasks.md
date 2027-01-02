# 008 Tasks

- [x] **T1: Limits service and Redis store** (`features/limits`, ADR 0009, `REDIS_URL`)
  - Done when: unit tests cover the windows, scoping, idempotency, expiry and Redis failures.
- [x] **T2: Wire the actions and forms, CI, guardrails, docs**
  - Done when: integration tests on a real Redis pass, existing database limits pass, lint, typecheck, unit, pgTAP,
    integration, browser tests and the build pass.

| # | Acceptance criterion | Named tests |
|---|---|---|
| 1 | Person limits | `src/features/limits/service.test.ts` "allows a person's 10th upload in a minute and refuses the 11th", "limits extraction starts at 5 per person per minute"; `limits.int.test.ts` "allows a person's 10th upload in a minute and refuses the 11th" |
| 2 | Organization limits | `service.test.ts` "refuses an organization's 31st upload in a minute, whoever sends it"; `limits.int.test.ts` "refuses an organization's 21st extraction start in a minute across several people" |
| 3 | One side effect per key | `service.test.ts` "runs once for a key and replays the first answer for a repeat", "answers in_progress for a repeat while the first is still running, and never runs twice"; `limits.int.test.ts` "a repeated upload with the same key creates no second invoice and gets the first answer", "runs a submission once even when the same key arrives twice at once" |
| 4 | Redis down: allowed and reported | `service.test.ts` "allows the request and reports it when Redis fails ...", "runs and reports when Redis fails before the claim (fail open)"; `limits.int.test.ts` "lets requests through quickly and reports it, and keys are not remembered" |
| 5 | Database limits unchanged | pgTAP files 12, 15 and the existing integration tests |
| 7 | Sign-in limits | `src/features/limits/service.test.ts` "refuses an email address over its limit from any visitor, and no other address", "refuses a visitor who tries many email addresses, without counting against the last ones", "lets everyone through without Redis or when it fails, and reports the failure"; `src/features/auth/service.test.ts` "sends nothing when the address or the visitor is over our own limit", "tries no code once the limit is reached" |
| 6 | Redis confined | `src/test/guardrails.test.ts` "talks to Redis only from features/limits/store.ts, and never from browser code", "reads the agent URL and secret only in ..." |
