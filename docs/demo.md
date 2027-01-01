# Demo walkthrough

About 20 minutes, all on your own computer. You upload an invoice, see it read and routed, decide on one as an approver, and
stop the engine in the middle of an approval to see it carry on.

**What is real and what is not.** The app, the database rules, the workflow engine and the approval are real. The reader is a
**stand-in**: it does not read the page and always answers Fake Vendor Ltd, €1,234.56. Three demo files hold a hidden line that
makes it answer with a problem, so that you see what happens then. No AI model has
been measured in this project yet. All people and invoices are invented, and no money moves.

## You need
- Docker (running), Node 22.18 or newer, Python 3.12 or newer
- The [Temporal CLI](https://github.com/temporalio/cli/releases) 1.11 on the PATH

Commands are the same in Windows PowerShell and on Mac/Linux unless two versions are shown. If PowerShell says that running
scripts is disabled, type `npm.cmd` and `npx.cmd` instead of `npm` and `npx`.

## 1. Start the app with demo data
In the repository's root:
```
npm ci
npm run db:start
npm run demo:env
npm run demo:seed
npm run dev
```
The first `db:start` downloads images and can take several minutes. `demo:env` writes `.env.local` unless you have one.

**You see:** `demo:seed` prints one organization, three people and four invoices. It adds only what is missing, so you can run it
again. It refuses any database that is not on this computer.

| Person | Role |
|---|---|
| `demo-owner@example.com` | Owner |
| `demo-approver@example.com` | Approver |
| `demo-member@example.com` | Member (uploaded the invoices) |

## 2. Sign in as the approver
1. Open http://localhost:3000/sign-in?next=/approval-desk-demo and type `demo-approver@example.com`.
2. Open the local mail page, http://127.0.0.1:54324, and use the link in the newest mail. It must open in the same browser.

**You see:** the dashboard of "Approval Desk Demo", your role "Approver", and four invoices that say **Waiting to start**.
They are safe in the database, although nothing that could process them is running.

## 3. Start the engine, the reader and the bridge
Three more terminals, each starting in the repository's root. Leave them open.

**Terminal A: Temporal.** The file keeps its state when you stop it.
```
temporal server start-dev --ip 127.0.0.1 --db-filename temporal-local.db
```

**Terminal B: the agent service with the stand-in reader.**

Windows PowerShell:
```powershell
cd services/agents
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
$env:AGENT_SERVICE_TOKEN = "local-only-agent-token-0123456789abcdef"
$env:EXTRACTION_PROVIDER = "fake"
$env:EXTRACTION_FAKE_MARKERS = "1"
.venv\Scripts\python -m uvicorn --factory agent_service.main:create_app --host 127.0.0.1 --port 8001
```
Mac/Linux:
```bash
cd services/agents
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
export AGENT_SERVICE_TOKEN=local-only-agent-token-0123456789abcdef
export EXTRACTION_PROVIDER=fake
export EXTRACTION_FAKE_MARKERS=1
.venv/bin/python -m uvicorn --factory agent_service.main:create_app --host 127.0.0.1 --port 8001
```
`EXTRACTION_FAKE_MARKERS=1` makes the stand-in listen to those hidden lines. Without it every demo invoice is approved
automatically and nothing is left for a person. It is for demos and tests only.

**Terminal C: the bridge.** The database key stays in this terminal. Do not put it in a file.

Windows PowerShell:
```powershell
$env:SUPABASE_URL = "http://127.0.0.1:54321"
$env:SUPABASE_SERVICE_ROLE_KEY = (npx supabase status -o json | Out-String | ConvertFrom-Json).SERVICE_ROLE_KEY
$env:AGENT_SERVICE_URL = "http://127.0.0.1:8001"
$env:AGENT_SERVICE_TOKEN = "local-only-agent-token-0123456789abcdef"
$env:TEMPORAL_ADDRESS = "127.0.0.1:7233"
cd services/bridge
npm ci
node src/main.ts
```
Mac/Linux:
```bash
export SUPABASE_URL=http://127.0.0.1:54321
export SUPABASE_SERVICE_ROLE_KEY="$(npx supabase status -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).SERVICE_ROLE_KEY))')"
export AGENT_SERVICE_URL=http://127.0.0.1:8001
export AGENT_SERVICE_TOKEN=local-only-agent-token-0123456789abcdef
export TEMPORAL_ADDRESS=127.0.0.1:7233
cd services/bridge
npm ci
node src/main.ts
```

**You see:** terminal C says `bridge: running`. Reload the dashboard after a few seconds:

| Invoice | Status | Why |
|---|---|---|
| `coffee-beans.pdf` | Approved automatically | Nothing is wrong with it, and it is under the demo's limit of €1,500 |
| `office-chairs.pdf` | Waiting for approval | No vendor name was found |
| `printer-paper.pdf` | Waiting for approval | The same |
| `credit-note.pdf` | Waiting for approval | Its total is negative |

An approval uses the rules that are set at the moment it starts. You can change them as owner under **Approval settings**.

## 4. Upload an invoice
1. Open a **private window** and sign in there as `demo-member@example.com`, as in step 2.
2. Go to **Invoices**, choose `docs/postman/sample-invoice.png` from this repository, and press **Upload invoice**.

**You see:** "Invoice uploaded." Open it with **View it** and reload after a few seconds. The status is **Approved automatically**,
and the values are the stand-in's. (The picture is blank: this shows the path of an invoice, not the quality of a reading.)

The **Timeline** at the bottom lists every step: sent for approval, reading started and finished, approved automatically by the
rules, amount reserved, amount posted, finished.

Uploading the same file again is refused, with a link to the first one.

## 5. Decide as the approver
Back in the approver's window:
1. **Invoices**, `office-chairs.pdf`, **Open the approval**. The page says why a person decides, what was read and how sure the
   reader was. Press **Approve**.

   **You see:** "You approved this invoice." A few seconds later its invoice page says **Approved**.
2. Open the approval of `credit-note.pdf` the same way.

   **You see:** "The total is negative" among the reasons, and no Approve button. Type a reason and press **Reject**. The reason
   is then on the timeline.

## 6. Stop everything in the middle of an approval
`printer-paper.pdf` is still waiting for a person. Its workflow is in the middle of its run.

1. In terminal C (the bridge) press **Ctrl+C**. It says `bridge: stopped`.
2. In terminal A (Temporal) press **Ctrl+C**. Now nothing that runs workflows is left.
3. In the approver's window open the approval of `printer-paper.pdf` and press **Approve**.

   **You see:** "You approved this invoice." The decision is saved in the database. On the invoice page the status is **Being
   processed**, and the last timeline entry is **Approved**. Reload as often as you like: nothing more happens.
4. In terminal A start Temporal again, with the same file:
   ```
   temporal server start-dev --ip 127.0.0.1 --db-filename temporal-local.db
   ```
5. When it is up, start the bridge again in terminal C (its settings are still there):
   ```
   node src/main.ts
   ```
6. Reload the invoice page. Give it up to a minute.

   **You see:** the status is **Approved**. **The timeline is the proof:** after your decision come **Amount posted as approved** and
   **Finished: approved**, each exactly once. "Approval started" and "Reading started" are also there only once, from before
   the stop: the workflow went on where it was and did not begin again.

Temporal's own page, http://127.0.0.1:8233, shows the same run from its side.

## 7. Clean reset
1. Stop the bridge, Temporal, the agent service and `npm run dev` with **Ctrl+C**.
2. Delete Temporal's state. It belongs to the invoices that you are about to delete.

   Windows PowerShell: `Remove-Item temporal-local.db*`

   Mac/Linux: `rm -f temporal-local.db*`
3. Empty the local database and fill it again. **This deletes everything in your local Supabase database**, not only the demo.
   ```
   npm run db:reset
   npm run demo:seed
   ```
4. Sign in again: the old sign-in belongs to a person who no longer exists.

To stop instead, run `npm run db:stop`. To also delete the local database and its files, run `npx supabase stop --no-backup`.

## If something looks wrong
| You see | Do this |
|---|---|
| `demo:seed` says the local stack does not answer | Start Docker, then `npm run db:start` |
| Invoices stay "Waiting to start" | The bridge is not running, or cannot reach Temporal. Look at terminal C |
| `bridge: missing or invalid settings: ...` | Set the named settings again in that terminal |
| Invoices stay "Being processed" | The agent service is not running, or its token is not the bridge's. The bridge keeps trying for a while, then asks a person |
| The sign-in link does not work | Use the newest mail, once, in the browser window where you asked for it |
| Every invoice was approved automatically | The agent service was started without `EXTRACTION_FAKE_MARKERS=1`. Reset and start again |
