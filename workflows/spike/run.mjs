// Runs every scenario against a throwaway Temporal and prints what was observed. See README.md.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Connection } from "@temporalio/client";
import { startStub } from "./stub.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ADDRESS = "127.0.0.1:7243";
const STUB_PORT = 4010;
const STUB_URL = `http://127.0.0.1:${STUB_PORT}`;
const data = mkdtempSync(join(tmpdir(), "workflow-spike-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const running = new Set();
const results = [];

function start(command, args, env = {}) {
  const child = spawn(command, args, { cwd: here, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (child.log += chunk));
  child.on("error", (error) => (child.log += error.message));
  running.add(child);
  return child;
}
function kill(child) {
  running.delete(child);
  if (child.exitCode !== null) return Promise.resolve();
  // SIGKILL: no chance to finish work or say goodbye, like a crashed machine.
  return new Promise((resolve) => (child.once("exit", resolve), child.kill("SIGKILL")));
}
async function until(what, check, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await Promise.resolve(check()).catch(() => false)) return;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const engine = () =>
  start("temporal", ["server", "start-dev", "--headless", "--ip", "127.0.0.1", "--port", "7243", "--db-filename", join(data, "temporal.db").replaceAll("\\", "/")]);
const zigflow = () =>
  start(
    "zigflow",
    ["run", "--disable-telemetry", "--temporal-address", ADDRESS, "--health-listen-address", "127.0.0.1:3971",
      "--metrics-listen-address", "127.0.0.1:9971", 
      ...["approve", "race", "switch", "traps/switch-to-step", "traps/two-waits"].flatMap((name) => ["-f", `${name}.zigflow.yaml`])],
    { ZIGGY_STUB_URL: STUB_URL, ZIGGY_STUB_TOKEN: "spike-secret" },
  );
const sdkWorker = () => start(process.execPath, ["sdk/worker.mjs", ADDRESS, STUB_URL]);
const connect = () => Connection.connect({ address: ADDRESS, connectTimeout: 1000 });

async function scenario(name, expected, body) {
  try {
    const observed = await body();
    results.push({ name, ok: JSON.stringify(observed) === JSON.stringify(expected), observed, expected });
  } catch (error) {
    results.push({ name, ok: false, observed: `error: ${error.cause?.message ?? error.message}`, expected });
  }
}

const stub = await startStub(STUB_PORT);
let server = engine();
let workers = [];
try {
  let connection;
  await until("Temporal", async () => {
    connection = await connect();
    await connection.workflowService.describeNamespace({ namespace: "default" });
    return true;
  });
  const client = new Client({ connection }).workflow;
  workers = [zigflow(), sdkWorker()];
  await until("the SDK worker", () => workers[1].log.includes("READY"), 60_000);

  const begin = (type, id, input = {}) =>
    client.start(type, { taskQueue: type.startsWith("sdk") ? "spike-sdk" : "spike-zigflow", workflowId: id, args: [{ id, ...input }] });
  const done = (handle, ms = 40_000) =>
    Promise.race([handle.result().then((r) => r?.outcome ?? r), sleep(ms).then(() => "STILL WAITING")]);
  const read = (id) => until(`${id} to be read`, () => stub.steps(id).includes("read"));
  const decide = (handle, decision = "approved") => handle.signal("decision", { decision });
  // Payloads are base64 in the history: decode every text in it before looking for the secret.
  const history = async (handle) => {
    const encoded = JSON.stringify((await handle.fetchHistory()).events, (_, value) => (typeof value === "bigint" ? String(value) : value));
    return encoded + [...encoded.matchAll(/"([A-Za-z0-9+/=]{12,})"/g)].map((match) => Buffer.from(match[1], "base64").toString()).join("\n");
  };
  const deadlines = (sla) => ({ slaSeconds: sla, dueAt: new Date(Date.now() + sla * 1000).toISOString(), expiresAt: new Date(Date.now() + sla * 3000).toISOString() });

  // Both engines, the same expectations.
  const both = (type, tag) => [
    scenario(`${tag} HTTP call and branch: auto path skips the wait`, ["approved", ["read", "post", "finalize"]], async () => {
      const handle = await begin(type, `${tag}-auto`, { slaSeconds: 6 });
      return [await done(handle), stub.steps(`${tag}-auto`)];
    }),
    scenario(`${tag} signal: approve`, ["approved", ["read", "post", "finalize"]], async () => {
      const handle = await begin(type, `${tag}-approve`, { slaSeconds: 60 });
      await read(`${tag}-approve`);
      await decide(handle);
      return [await done(handle), stub.steps(`${tag}-approve`)];
    }),
    scenario(`${tag} signal: reject releases`, ["rejected", ["read", "release"]], async () => {
      const handle = await begin(type, `${tag}-reject`, { slaSeconds: 60 });
      await read(`${tag}-reject`);
      await decide(handle, "rejected");
      return [await done(handle), stub.steps(`${tag}-reject`)];
    }),
    scenario(`${tag} same signal twice: one effect`, ["approved", 1, 1], async () => {
      const handle = await begin(type, `${tag}-twice`, { slaSeconds: 60 });
      await read(`${tag}-twice`);
      await Promise.all([decide(handle), decide(handle)]);
      const outcome = await done(handle);
      const count = (step) => stub.steps(`${tag}-twice`).filter((s) => s === step).length;
      return [outcome, count("post"), count("finalize")];
    }),
    scenario(`${tag} compensation: finalize fails, post is undone`, ["needs_attention", ["read", "post", "finalize", "finalize", "finalize", "release"]], async () => {
      const handle = await begin(type, `${tag}-fail`, { slaSeconds: 60 });
      await read(`${tag}-fail`);
      await decide(handle);
      return [await done(handle), stub.steps(`${tag}-fail`)];
    }),
    scenario(`${tag} same workflow id twice: second start refused`, "WorkflowExecutionAlreadyStartedError", async () => {
      const handle = await begin(type, `${tag}-dup`, { slaSeconds: 60 });
      const error = await begin(type, `${tag}-dup`, { slaSeconds: 60 }).then(() => "started", (e) => e.name);
      await handle.terminate();
      return error;
    }),
    scenario(`${tag} secret in the history: ${type === "sdkApprove" ? "no" : "YES, readable"}`, [true, type !== "sdkApprove"], async () => {
      const handle = await begin(type, `${tag}-auto-secret`, { slaSeconds: 6 });
      await done(handle);
      return [stub.calls(`${tag}-auto-secret`).every((c) => c.authorized), (await history(handle)).includes("spike-secret")];
    }),
  ];
  await Promise.all([
    ...both("spike-approve", "zigflow"),
    ...both("sdkApprove", "sdk"),
    scenario("zigflow timer: no answer expires", ["expired", ["read", "expire", "release"]], async () => {
      const handle = await begin("spike-approve", "zigflow-expire");
      return [await done(handle), stub.steps("zigflow-expire")];
    }),
    scenario("zigflow race: deadlines from the input escalate, then expire", ["expired", ["escalate", "expire"]], async () => {
      const handle = await begin("spike-race", "race-timer", deadlines(2));
      return [await done(handle), stub.steps("race-timer")];
    }),
    scenario("zigflow race: a signal to the branch's own id wins, after the escalation", ["approved", ["escalate"]], async () => {
      const handle = await begin("spike-race", "race-child", deadlines(4));
      await until("the escalation", () => stub.steps("race-child").includes("escalate"));
      await decide(client.getHandle("race-child_fork_person"));
      return [await done(handle), stub.steps("race-child")];
    }),
    scenario("GAP zigflow race: a signal to the workflow is accepted and lost", "expired", async () => {
      const handle = await begin("spike-race", "race-parent", deadlines(3));
      await sleep(1500);
      await decide(handle);
      return done(handle);
    }),
    scenario("zigflow switch to a nested do", ["auto", "human"], async () =>
      Promise.all([begin("spike-switch", "switch-a", { route: "auto_approve" }), begin("spike-switch", "switch-h", { route: "x" })].map(async (h) => done(await h))),
    ),
    scenario("GAP zigflow switch to a plain step: valid file, never finishes", "STILL WAITING", async () => {
      const handle = await begin("spike-switch-trap", "switch-trap", { route: "auto_approve" });
      const outcome = await done(handle, 10_000);
      await handle.terminate();
      return outcome;
    }),
    scenario("zigflow two waits: decision before it is late", ["approved", []], async () => {
      const handle = await begin("spike-two-waits", "two-early");
      await sleep(500);
      await decide(handle);
      return [await done(handle, 20_000), stub.steps("two-early")];
    }),
    scenario("GAP zigflow two waits: decision after the escalation is lost", ["timeout", ["escalate"]], async () => {
      const handle = await begin("spike-two-waits", "two-late");
      await until("the escalation", () => stub.steps("two-late").includes("escalate"));
      await sleep(500);
      await decide(handle);
      const outcome = await done(handle, 20_000).catch((error) => (/errors\/timeout/.test(error.cause?.message) ? "timeout" : "other"));
      return [outcome, stub.steps("two-late")];
    }),
    scenario("sdk timers from input: due soon, overdue, expired", ["expired", ["read", "due-soon", "escalate", "expire", "release"]], async () => {
      const handle = await begin("sdkApprove", "sdk-expire", { slaSeconds: 2 });
      return [await done(handle), stub.steps("sdk-expire")];
    }),
    scenario("sdk decision after the escalation", ["approved", ["read", "due-soon", "escalate", "post", "finalize"]], async () => {
      const handle = await begin("sdkApprove", "sdk-late", { slaSeconds: 4 });
      await until("the escalation", () => stub.steps("sdk-late").includes("escalate"));
      await decide(handle);
      return [await done(handle), stub.steps("sdk-late")];
    }),
  ]);

  // Crashes: both workers and the engine are killed while runs wait, then started again.
  const SLA = 6;
  const crash = async (tag, type, waitMs, signalId = (id) => id) => {
    const started = Date.now();
    const kept = await begin(type, `${tag}-restart`, deadlines(60));
    const late = await begin(type, `${tag}-restart-timer`, deadlines(SLA));
    if (type === "spike-race") await until("the branch", async () => (await client.getHandle(signalId(`${tag}-restart`)).describe(), true));
    else await Promise.all([read(`${tag}-restart`), read(`${tag}-restart-timer`)]);
    return { tag, kept, late, started, waitMs, target: client.getHandle(signalId(`${tag}-restart`)) };
  };
  const crashed = await Promise.all([
    crash("zigflow", "spike-approve", 12_000),
    crash("zigflow race", "spike-race", SLA * 3000, (id) => `${id}_fork_person`),
    crash("sdk", "sdkApprove", SLA * 3000),
  ]);
  await Promise.all(workers.map(kill));
  await kill(server);
  // Decided while nothing is running to react to it: the engine must be up to accept it, the worker need not be.
  server = engine();
  await until("Temporal after its restart", async () => {
    const probe = await connect();
    await probe.workflowService.describeNamespace({ namespace: "default" });
    return true;
  });
  for (const { target } of crashed) await until("the signal to be accepted", async () => (await decide(target), true));
  workers = [zigflow(), sdkWorker()];
  await Promise.all(
    crashed.flatMap(({ tag, kept, late, started, waitMs }) => [
      scenario(`${tag} worker and engine killed: waiting run continues, nothing repeated`, ["approved", tag === "zigflow race" ? [] : ["read", "post", "finalize"]], async () => [
        await done(kept), stub.steps(`${tag}-restart`),
      ]),
      scenario(`${tag} worker and engine killed: deadline fires once, at its original time`, ["expired", 1, true], async () => {
        const outcome = await done(late);
        const expiries = stub.calls(`${tag}-restart-timer`).filter((c) => c.step === "expire");
        const after = expiries[0].at - started;
        console.log(`  ${tag}: due after ${waitMs} ms, fired after ${after} ms`);
        return [outcome, expiries.length, after >= waitMs && after < waitMs + 6_000];
      }),
    ]),
  );
} catch (error) {
  results.push({ name: "runner", ok: false, observed: error.stack, expected: "no error" });
  for (const child of running) console.log(child.spawnargs[0], child.log.slice(0, 1500));
} finally {
  await Promise.all([...running].map(kill));
  stub.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
for (const { name, ok, observed, expected } of results.sort((a, b) => a.name.localeCompare(b.name))) {
  console.log(`${ok ? "yes" : "NO "}  ${name}`);
  if (!ok) console.log(`       wanted ${JSON.stringify(expected)}\n       saw    ${JSON.stringify(observed)}`);
}
process.exit(0);
