# Approval Desk

Small businesses approve supplier invoices by email. Approvals stall, get lost, or are paid twice. In Approval Desk you upload an
invoice, software reads it, fixed rules decide whether a person must look at it, and every step is written down.

This is a learning and portfolio project, built from written specs. It is not a product you can sign up for.

## Status
**Works today, on your own computer and in CI**
- Sign-in by email link, organizations, invitations, and four roles
- Upload of PDF, PNG and JPEG files, with duplicate detection
- Reading, rules, automatic approval or a person's decision, deadlines, and undo when a late step fails
- A timeline for every invoice

**Not there yet**
- **No AI model has been measured.** The demo and all tests use a stand-in reader that gives a fixed answer and does not look at
  the file. An adapter for Google Gemini is written but has never been run against the real service
  ([ADR 0006](docs/adr/0006-gemini-first-real-provider.md)). So there is no accuracy figure, and the
  [evaluation report](docs/specs/003-invoice-extraction/eval.md) says so too.
- No hosted version and no monitoring. Email reminders and an encrypted nightly backup are built, but not switched on anywhere.
- No real payments. The ledger is a simulation.

Details: [docs/progress.md](docs/progress.md).

## How it works
```mermaid
flowchart LR
    person([Person]) --> web[Web app<br/>Next.js]

    subgraph supabase[Supabase]
        db[(Postgres<br/>invoices, rules, timeline)]
        outbox[(Outbox<br/>work to hand over)]
        files[(Private files)]
    end

    web -->|acts as the signed-in person| db
    web -->|uploads| files
    db -->|same transaction| outbox

    bridge[Bridge<br/>relay and workflow worker]
    bridge -->|collects work| outbox
    bridge -->|reads one file| files
    bridge -->|records each step| db
    bridge <-->|workflows, signals, timers| temporal[Temporal]
    bridge -->|sends the file| agent[Agent service<br/>FastAPI]
    agent -.->|optional, never measured| model[Gemini]
```
1. An upload stores the file and, in one database transaction, the invoice and a note in the outbox that it needs an approval.
2. The bridge collects the note and starts a workflow in Temporal.
3. The workflow's steps run in the bridge: have the agent service read the file, apply the rules, and wait for a person if needed.
4. A person's decision is saved by the web app as that person. The bridge then tells the workflow.

The web app never calls the agent service or Temporal. If they are down, uploads and decisions still work and are carried out
later. The agent service has no access to the database.

## Stack
| Part | Made with |
|---|---|
| Web app | Next.js 16, React 19, TypeScript, Tailwind CSS, Zod |
| Data, sign-in, files | Supabase: Postgres with row level security, Auth, Storage |
| Workflows | Temporal with its TypeScript SDK, run by the bridge (Node) |
| Reading | Python, FastAPI, Pydantic |
| Request limits (optional) | Redis |
| Tests | Vitest, pgTAP, Playwright, pytest, GitHub Actions |

## Run it
You need Node 22.18 or newer and Docker, running. In a clone of this repository:
```
npm ci
npm run db:start
npm run demo:env
npm run demo:seed
npm run dev
```
Then open http://localhost:3000. `demo:env` writes `.env.local` for the local database, and `demo:seed` adds an invented
organization with three people and four invoices and says how to sign in.

These five commands give you the app with its data. To see invoices read and approved, three more programs must run (Temporal,
the agent service and the bridge): **[docs/demo.md](docs/demo.md)** is the full walkthrough, including stopping the engine in the
middle of an approval.

## What I learned
- **Write to the database first, tell the engine later.** An outbox row saved with the invoice removes the moment where one
  succeeds and the other fails ([ADR 0007](docs/adr/0007-workflow-bridge-and-trusted-recorder.md)).
- **Try the risky tool before building on it.** A small test showed that the low-code workflow tool I had planned could lose a
  person's decision without an error. I changed the plan before writing product code
  ([ADR 0003](docs/adr/0003-temporal-and-zigflow-for-orchestration.md)).
- **Who wrote a value matters as much as the value.** An automatic approval may only use a reading recorded by the trusted
  worker, never one that a member could have written.
- **Put the rules that must hold in the database.** Separation between organizations, one decision per invoice and an append-only
  history hold whichever code calls.
- **Repeated delivery is normal.** Each step can run twice without doing its work twice.

## Trade-offs
| Choice | What it gives | What it costs |
|---|---|---|
| One database for all organizations, separated by row level security | Simple and cheap to run | Every table needs policies and tests for them |
| Rules inside Postgres | The worker cannot invent its inputs | More SQL, tested separately |
| Temporal and a separate bridge | Approvals survive restarts and can wait for days | Three extra programs to run |
| Bridge holds the all-powerful database key | The web app does not need it | The key's limits are our code and tests, not the database |
| A fixed stand-in reader | Free, repeatable tests | Says nothing about real reading quality |

## Limits
- A wrong value can be corrected only while the invoice waits for a decision, at most 10 times.
- Reminders about deadlines are sent only when a mail provider is set up. Without one they are visible in the app only.
- An invoice that was rejected, or that nobody decided on, can be opened again once.
- Files up to 4 MB, PDFs up to 10 pages, 200 invoices a month and 200 MB of files per organization.
- Never send real customers' invoices through a free Gemini key: Google may use them.

## More
- [Demo walkthrough](docs/demo.md) and [case study](docs/case-study.md)
- [Product brief](docs/product-brief.md): who it is for and what is out of scope
- [Constitution](docs/constitution.md): the rules every change follows
- [Architecture](docs/architecture.md): the first draft of the system's shape
- [Decisions](docs/adr/) and [specs](docs/specs/): one folder per feature with `spec.md`, `plan.md` and `tasks.md`
- [Developer setup](docs/dev-setup.md), [bridge](services/bridge/README.md), [agent service](services/agents/README.md)
