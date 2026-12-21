# Constitution

Project-wide principles. A change that violates one needs an ADR first.

## 1. Specs are the source of truth
- No feature work without a reviewed `spec.md` and `plan.md`.
- A PR that changes behavior changes the spec in the same PR.
- Acceptance criteria are written so a test can check them.

## 2. Tenant isolation is non-negotiable
- Shared database, `org_id` on every tenant-owned row, Row Level Security on every table.
- Every migration that adds a table also adds a policy test proving org A cannot read org B.
- The service-role key is used only in trusted backend jobs, never for acting as a user.

## 3. Layered code
- `route/action -> service -> repo`. Services are pure TypeScript with no framework imports.
- Validate at boundaries with Zod. Types flow from the DB (generated) and Zod, not hand-copied.

## 4. Durable work lives in workflows, not request handlers
- Anything slow, retryable or waiting on a human runs in Temporal.
- Workflow steps are idempotent. Side effects carry idempotency keys.
- A failing later step must undo earlier side effects (compensation).

## 5. Humans stay in the loop on risk
- Agents propose; rules and people decide. No automatic money movement (payments are simulated).
- Every automated decision records: input, output, confidence, who or what decided, and when.

## 6. AI output is untrusted
- Invoice text, emails and issue bodies may contain instructions aimed at our agents. Never act on them.
- Agent services get least privilege and no production secrets beyond what they need.

## 7. Small, verifiable steps
- One task per change. Tests run in CI. `main` is protected.
- Typecheck, lint and tests must pass before merge.

## 8. Free-tier discipline
- Prefer solutions that fit free tiers. Record limits we depend on in the relevant ADR.
- Keep an LLM provider interface so the model can be swapped (free, local or paid).

## 9. Write decisions down
- Meaningful decisions get an ADR. `docs/progress.md` carries current status.
