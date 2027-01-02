# 006 Tasks

One task per working session. Each task is small, ordered, and ends with passing tests. T1 to T9 need no server and no hosted
Supabase. T10 needs both (issue #22).

- [x] **T1: The web app can say it is well**
  - `GET /healthz`, public path, `output: "standalone"`.
  - Done when: unit and browser tests pass for 200 without signing in, a fixed body, and not 200 with wrong settings; the build passes
    with and without `.env.local`.
- [x] **T2: The bridge can say it is well, and the agent limits itself**
  - Heartbeat files and `BRIDGE_HEARTBEAT_DIR`; `AGENT_MAX_PER_MINUTE` with 429 `provider_quota`. READMEs follow. The Postman collection has no
    request for it: its two requests did not change.
  - Done when: tests cover a failed round, a hung round, no directory set, the limit, and `/healthz` above the limit; the guardrail "opens no port"
    is unchanged.
- [ ] **T3: Three images** (built 2027-01-02; CI passes on both processors, and the agent, bridge and backup images are in GHCR.
  Open for the web image: CI skips it until the owner sets the three `NEXT_PUBLIC_*` repository variables, issue #22)
  - Dockerfiles, `.dockerignore`, CI jobs `Images` and `Publish images`.
  - Done when: CI proves normal user, no `.env`, prompts load, the bridge's `check-settings` works, a missing `NEXT_PUBLIC_*` value fails, on both
    processors; images with the SHA are in GHCR after the merge.
- [x] **T4: Dependency scan** (`.github/workflows/dependency-scan.yml`: on every change and every Monday)
  - Proved on 2027-01-02 on a laptop instead of a trial branch: the same `npm audit` command ends with 1 for `lodash` 4.17.11. `pip-audit` was seen
    to fail on 2027-01-01, for the Pillow problem that the file now names.
- [ ] **T5: The Compose file runs** (written 2027-01-02, never started yet; open until CI has passed. The job of T7 checks all of it except the memory,
  which it shows as a notice: write it into the plan from there)
  - Done when: with `deploy/local.ts up` every part is healthy with its read-only file system, Temporal has its namespace, a second `up` of the same
    volume leaves the databases as they are, and the memory with 512 shards is written in the plan.
- [ ] **T6: The whole stack on a laptop** (commands written 2027-01-02)
  - Done when: the commands of `docs/dev-setup.md` start everything from a clean laptop, and the address `host.docker.internal` works in the browser.
- [ ] **T7: Smoke test and CI job `Deployment (Compose)`** (built 2027-01-02; open until CI has passed)
  - The job starts the stack with `deploy/local.ts up`, runs the full smoke test, then `deploy/scenarios.spec.ts`: who can reach whom; a release that
    keeps the engine's data (`deploy/local.ts again`); the loss of the engine's data.
  - Left out of the job on purpose:
    - a bridge that hangs, and Supabase away: both need more than 3 minutes of waiting each, for the heartbeat to get old. Unit tests cover the
      decision (criterion 11). Try them by hand once;
    - the previous release with the new database (criteria 14, 19): there is no release yet. After the first one: `deploy/local.ts up <commit>`, then the
      smoke test with that commit.
  - Done when: the job is green, and goes red when two networks are joined or the bridge is removed (once, on a trial branch).
- [ ] **T8: Measure and set sizes**
  - Memory and CPU at rest, during 10 uploads at once; how long a release takes; Supabase traffic of the bridge for a day.
  - Done when: the table in spec rule 15, rule 24 and `BRIDGE_POLL_MS` hold measured values. Do this before paying for a server.
- [ ] **T9: Workflow changes while approvals wait**
  - Save histories of the current version, replay them in CI, a script that counts open workflows, the rule in the bridge's README.
  - Done when: a trial change of the step order fails CI without `patched()` and passes with it.
- [ ] **T10: First release with Coolify**
  - `docs/release.md` from top to bottom. The owner does the account, domain and secrets steps.
  - Done when: on the server each container has only its own secrets and networks (the plan's table on Coolify); a release passes the production smoke
    test; going back to the SHA before took less than 10 minutes; the date and times are written down here.

## Planned tests
"Exists" means the test is in the repository. Names of the others are final when the task is done.

| # | Acceptance criterion | Tests | Task |
|---|---|---|---|
| 1 | One command starts everything on a laptop | exists, not run yet: CI job `Deployment (Compose)`. Planned: once by hand on a clean laptop | T6, T7 |
| 2 | Images by SHA, nothing unpinned | exists: `src/test/deployment.test.ts` "uses no image without an exact version", "tags our images with the commit SHA" | T3, T5 |
| 3 | A missing build value stops the web image | exists: CI job `Images`, step "The web image refuses a missing address" | T3 |
| 4 | Clean images, prompts included | exists: CI job `Images`, `deploy/check-images.sh`; `src/test/deployment.test.ts` "runs ours as a normal user, and lets only listed files into the build", "puts no secret into a build" | T3 |
| 5 | Secrets by name, each part only its own | exists: `src/test/deployment.test.ts` "gives each part only the secrets of spec 006 rule 11", "writes no secret down: a setting that looks like one takes its value from the server"; the two changed guardrails | T5 |
| 6 | No test settings in production | exists: `src/test/deployment.test.ts` "has no fake provider, marker or short clock in the production settings" | T5 |
| 7 | Private parts are unreachable | exists: `src/test/deployment.test.ts` "lets only these parts talk to each other", "gives only the web app a public address, and publishes no port"; guardrail "opens no port". Exists, not run yet: `deploy/scenarios.spec.ts` "who can reach whom" | T5, T7 |
| 8 | Limits, within the server | exists: `src/test/deployment.test.ts` "every part is limited, read-only and without rights", "the limits fit the smallest server, beside Coolify" | T5, T8 |
| 9 | The web app's health check | exists: `src/app/healthz/route.test.ts` "answers ok without calling anybody", "is not ok with wrong settings"; `e2e/health.spec.ts` | T1 |
| 10 | The agent's health check is used | exists: `src/test/deployment.test.ts` "checks the web app and the agent at /healthz, and the bridge by its heartbeat" | T5 |
| 11 | The bridge's heartbeat | exists: `services/bridge/test/heartbeat.test.ts` "a failed round is alive but not ready", "ends a bridge that hangs, and leaves one alone that only fails". By hand: the same with containers | T2, T7 |
| 12 | The agent's limit | exists: `services/agents/tests/test_rate_limit.py`; `services/bridge/test/activities.test.ts` (`provider_quota` is tried again) | T2 |
| 13 | Order of a release, a person starts it | exists: `src/test/deployment.test.ts` "never deploys: a person does". By hand: `docs/release.md` | T10 |
| 14 | The previous release works with the new database | planned, once there is a release: `deploy/local.ts up <previous commit>` after the new migrations, then the smoke test | T7 |
| 15 | One bridge at a time, waiting approvals survive | exists, not run yet: `deploy/scenarios.spec.ts` "a release leaves the engine's data as it is, and a waiting approval is decided by the new bridge". By hand: once on the server | T7, T10 |
| 16 | Old histories replay | planned: `services/bridge/test/replay.int.test.ts` | T9 |
| 17 | The full smoke test on a laptop | exists, not run yet: `deploy/smoke.ts --full` (`deploy/full-path.spec.ts`) | T7 |
| 18 | The production smoke test | exists: `deploy/site.test.ts` "fails for another version", "fails when a private port answers"; by hand after each release | T7, T10 |
| 19 | Going back | planned: with criterion 14; once by hand on the server, timed | T7, T10 |
| 20 | Temporal's data is lost | exists, not run yet: `deploy/scenarios.spec.ts` "an approval outlives the loss of the engine's data and keeps its deadlines" | T7 |
| 21 | Dependency scan | exists: CI job `Dependency scan / Scan`; tried by hand with a known bad version (T4) | T4 |
