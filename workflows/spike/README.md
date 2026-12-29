# Workflow spike (spec 004 T1, issue #40)

Not product code. It shows what Zigflow can and cannot do for the approval flow, and the same flow in the Temporal
TypeScript SDK. Results and the decision: `docs/adr/0003-temporal-and-zigflow-for-orchestration.md`.

| File | What it is |
| --- | --- |
| `approve.zigflow.yaml` | HTTP call, branch, wait for a decision with a fixed deadline, post, undo |
| `race.zigflow.yaml` | A decision raced against two deadlines that come from the input |
| `switch.zigflow.yaml` | A branch that jumps to a nested `do` |
| `traps/` | Files that pass validation and then lose a decision or never finish |
| `invalid/` | A file `zigflow validate` must refuse |
| `sdk/` | The same flow with the Temporal TypeScript SDK |
| `stub.mjs` | Stands in for the bridge and the agent service, and records every call |
| `run.mjs` | Starts everything, runs every scenario, prints wanted against seen |

## Run it
Free and local: no account, no key, no Docker.

1. Put `temporal` (CLI 1.11.0, https://github.com/temporalio/cli/releases) and `zigflow` (0.18.1,
   https://github.com/zigflow/zigflow/releases) on your `PATH`. Check each file against the release's `checksums.txt`.
2. `cd workflows/spike`, `npm ci`, `npm run spike`. It takes about a minute and needs the ports 7243, 3971, 9971 and
   4010 free.

Each line starts with `yes` (seen as expected) or `NO`. A line starting with `GAP` is a limit of Zigflow that was
reproduced: `yes` there means the problem is still present. If a newer Zigflow turns one into `NO`, look at ADR 0003 again.

Checks that need no engine: `zigflow validate <file>` and `node sdk/check.mjs`.

On Windows, give `temporal server start-dev --db-filename` a path with forward slashes: with backslashes it crashed.
