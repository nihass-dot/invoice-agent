# 006 Tasks

One task per working session. Each task is small, ordered, and ends with passing tests. Nothing starts before the spec is `reviewed`
and ADR 0013 is accepted. T1 to T9 need no machine and no hosted Supabase. T10 needs both (issue #22).

- [ ] **T1: The web app can say it is well**
  - `GET /healthz`, public path, `output: "standalone"`.
  - Done when: unit and browser tests pass for 200 without signing in, a fixed body, and not 200 with wrong settings; the build passes
    with and without `.env.local`.
- [ ] **T2: The bridge can say it is well, and the agent limits itself**
  - Heartbeat files and `BRIDGE_HEARTBEAT_DIR`; `AGENT_MAX_PER_MINUTE` with 429 `provider_quota`. READMEs and the Postman collection follow.
  - Done when: tests cover a failed round, a hung round, no directory set, the limit, and `/healthz` above the limit; the guardrail "opens no port"
    is unchanged.
- [ ] **T3: Three images**
  - Dockerfiles, `.dockerignore`, CI job `Images` (build and check; push from `main`).
  - Done when: CI proves normal user, no `.env`, prompts load, the bridge's `check-settings` works, a missing `NEXT_PUBLIC_*` value fails; images with the SHA
    are in GHCR after the merge.
- [ ] **T4: Dependency scan**
  - CI job for both Node packages and the agent. Left open by spec 003 T7.
  - Done when: a known bad version on a trial branch fails the job, and today's tree passes or each exception is written down with a date.
- [ ] **T5: Base parts in the cluster**
  - Namespace, network policies, Temporal's Postgres, schema job, Temporal, Redis, `deploy/secrets.sh`, the two guardrail exceptions.
  - Done when: on k3d Temporal is ready and has its namespace, the secret lists match the spec, the health check of Temporal is confirmed, and the memory
    with 512 shards is written in the plan.
- [ ] **T6: The whole stack on k3d**
  - Web, agent, bridge, ingress; `up.sh`, `down.sh`; `docs/dev-setup.md`.
  - Done when: at most five commands start everything from a clean laptop, and the address question in the plan is settled.
- [ ] **T7: Smoke test and CI job `Deployment (k3d)`**
  - `deploy/smoke.ts`, the network test, hung bridge, Supabase away, lost Temporal data.
  - Done when: the job is green, and goes red when a network policy or the bridge is removed.
- [ ] **T8: Measure and set sizes**
  - Memory and CPU at rest, during 10 uploads at once, and during a release; Supabase traffic of the bridge for a day.
  - Done when: the table in spec rule 15 and `BRIDGE_POLL_MS` hold measured values. Do this before choosing the machine.
- [ ] **T9: Workflow changes while approvals wait**
  - Save histories of the current version, replay them in CI, a script that counts open workflows, the rule in the bridge's README.
  - Done when: a trial change of the step order fails CI without `patched()` and passes with it.
- [ ] **T10: First release on k3s**
  - `k3s` variant, TLS, `release.yml`, `release.sh`, the operator's runbook. The owner does the account, domain and secrets steps.
  - Done when: a release passes the production smoke test; going back to the SHA before took less than 10 minutes; the date and times are written down here.

## Planned tests
None exists yet. Names are final when the task is done.

| # | Acceptance criterion | Planned tests | Task |
|---|---|---|---|
| 1 | A few commands start everything on k3d | CI job `Deployment (k3d)`, step "up.sh makes every part ready"; once by hand on a clean laptop | T6, T7 |
| 2 | Images by SHA, nothing unpinned | `src/test/deployment.test.ts` "uses no image without an exact version", "tags our images with the commit SHA" | T3, T5 |
| 3 | A missing build value stops the web image | CI job `Images`, step "the web image refuses a missing address" | T3 |
| 4 | Clean images, prompts included | CI job `Images`, steps "runs as a normal user", "holds no env file or secret", "the agent loads its prompts" | T3 |
| 5 | Secrets by name, each part only its own | `src/test/deployment.test.ts` "gives each part only the secrets of spec 006 rule 11"; `src/test/guardrails.test.ts` the two changed tests | T5 |
| 6 | No test settings in production | `src/test/deployment.test.ts` "has no fake provider, marker or short clock in the k3s settings" | T5, T10 |
| 7 | Private parts are unreachable | `deploy/test/network.sh` "a stranger pod reaches nothing"; `src/test/deployment.test.ts` "gives only the web app an ingress"; guardrail "opens no port" (exists) | T5, T7 |
| 8 | Requests and limits, within the machine | `src/test/deployment.test.ts` "every container has requests and limits", "the limits fit the target machine" | T5, T6, T8 |
| 9 | The web app's health check | `src/app/healthz/route.test.ts` "answers ok without calling anybody", "is not ok with wrong settings"; `e2e/health.spec.ts` "is open without signing in" | T1 |
| 10 | The agent's health check is used | `src/test/deployment.test.ts` "checks the agent at /healthz" | T6 |
| 11 | The bridge's heartbeat | `services/bridge/test/heartbeat.test.ts` "a failed round is alive but not ready", "a hung round leaves the file old"; `Deployment (k3d)`, step "the bridge is not restarted while Supabase is away" | T2, T7 |
| 12 | The agent's limit | `services/agents/tests/test_rate_limit.py` `test_one_reading_too_many_is_refused_as_quota`, `test_health_is_never_limited`; `services/bridge/test/reading.test.ts` "tries again later when the agent is at its limit" | T2 |
| 13 | Order of a release, stop on failure | `src/test/deployment.test.ts` "releases in order: migrations, agent, bridge, web, smoke test"; `deploy/test/release.sh` "a failed step stops the rest" | T10 |
| 14 | The previous release works with the new database | `Deployment (k3d)`, step "the previous images pass the smoke test after the new migrations" | T7 |
| 15 | One bridge at a time, waiting approvals survive | `src/test/deployment.test.ts` "stops the old bridge before it starts the new one"; `Deployment (k3d)`, step "an approval is decided after the bridge was replaced" | T6, T7 |
| 16 | Old histories replay | `services/bridge/test/replay.int.test.ts` "every saved history of an earlier version still replays", "a changed order is noticed" | T9 |
| 17 | The full smoke test on k3d | `deploy/smoke.ts --full` in `Deployment (k3d)` | T7 |
| 18 | The production smoke test | `deploy/smoke.ts` in `Release`; `deploy/test/smoke.test.ts` "fails for another SHA", "fails when a private port answers" | T7, T10 |
| 19 | Going back | `Deployment (k3d)`, step "goes back to the previous images without migrations"; once by hand on k3s, timed | T7, T10 |
| 20 | Temporal's data is lost | `Deployment (k3d)`, step "an approval survives an empty Temporal and keeps its deadline" | T7 |
| 21 | Dependency scan | CI job `Dependency scan`; the trial branch of T4 | T4 |
