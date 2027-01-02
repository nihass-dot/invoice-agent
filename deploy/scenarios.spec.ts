import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { taskDeadlines } from "../src/test/database";
import { approve, waitingInvoice } from "./invoice";
import { container, PROJECT } from "./parts";

// Spec 006 criteria 7, 15 and 20, against the containers of `node deploy/local.ts up`. They stop and start the whole stack.

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();

/** Stops and starts the stack. The same commit is built again, which takes seconds: Docker has every step already. */
async function local(command: "up" | "again"): Promise<void> {
  await run("node", ["deploy/local.ts", command], { maxBuffer: 64 * 1024 * 1024 }).catch((problem: { stdout: string; stderr: string }) => {
    throw new Error(`deploy/local.ts ${command} failed:\n${`${problem.stderr}\n${problem.stdout}`.slice(-2_500)}`);
  });
}

test.describe("who can reach whom (criterion 7)", () => {
  const PORTS = { agent: 8001, temporal: 7233, "temporal-db": 5432, redis: 6379 };
  type Part = keyof typeof PORTS;
  const ALL = Object.keys(PORTS) as Part[];
  const KNOCK = `const socket = require("net").connect({ host: process.argv[1], port: Number(process.argv[2]), timeout: 3000 });
    const say = (word) => { console.log(word); process.exit(); };
    socket.on("connect", () => say("open")).on("timeout", () => say("closed")).on("error", () => say("closed"));`;

  const inside = (part: "web" | "bridge") => ["exec", container(part)];
  /** A container of its own on this network. It uses the web app's image, because that has Node. */
  const newcomer = async (network: string) => ["run", "--rm", "--add-host", "host.docker.internal:host-gateway", "--network", network, await docker("inspect", "--format", "{{.Config.Image}}", container("web"))];
  const knock = (from: string[], host: string, port: number) => docker(...from, "node", "-e", KNOCK, host, String(port));
  /** On every network it is on. By number, because a name is known only on a shared network. */
  const addresses = async (part: Part) => (await docker("inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}", container(part))).split(/\s+/);

  async function expectClosed(from: string[], parts: Part[]): Promise<void> {
    for (const part of parts) {
      for (const address of await addresses(part)) {
        expect(address, part).toMatch(/^\d+(\.\d+){3}$/); // a stopped part has none, and would look closed
        expect(await knock(from, address, PORTS[part]), `${part} at ${address}`).toBe("closed");
      }
    }
  }

  test("the pairs that work together can", async () => {
    expect(await knock(inside("web"), "redis", PORTS.redis)).toBe("open");
    expect(await knock(inside("bridge"), "agent", PORTS.agent)).toBe("open");
    expect(await knock(inside("bridge"), "temporal", PORTS.temporal)).toBe("open");
    expect(await knock(await newcomer(`${PROJECT}_temporal-db`), "temporal-db", PORTS["temporal-db"])).toBe("open");
  });

  test("a stranger reaches no private part", async () => {
    const stranger = await newcomer("bridge");
    // It does have a network: it can open the local Supabase.
    expect(await knock(stranger, "host.docker.internal", 54321)).toBe("open");
    await expectClosed(stranger, ALL);
  });

  test("the web app reaches neither the agent nor the engine, and the bridge no database", async () => {
    await expectClosed(inside("web"), ["agent", "temporal", "temporal-db"]);
    await expectClosed(inside("bridge"), ["temporal-db", "redis"]);
  });

  test("the bridge listens on no port", async () => {
    // The kernel's list: the address is in the second column, and 0A in the fourth means listening. Docker's own name server
    // and anything else on 127.x cannot be reached from outside.
    const sockets = (await docker(...inside("bridge"), "sh", "-c", "cat /proc/net/tcp*")).split("\n").map((line) => line.trim().split(/\s+/));
    expect(sockets.length).toBeGreaterThan(2);
    const listening = sockets.filter((columns) => columns[3] === "0A").map((columns) => columns[1]!);
    expect(listening.filter((address) => !/7F:|^0{24}01000000:/.test(address))).toEqual([]);
  });
});

test.describe("approvals outlive the containers", () => {
  test.setTimeout(420_000);
  const idOf = (invoice: string) => /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.exec(invoice)![0];
  const ask = (database: string, sql: string) => docker("exec", container("temporal-db"), "psql", "-U", "temporal", "-d", database, "-v", "ON_ERROR_STOP=1", "-qtA", "-c", sql);

  /** The engine's own number of the invoice's workflow. A workflow that is started again gets another one. */
  const workflowRun = (id: string) => ask("temporal", `select encode(run_id, 'hex') from current_executions where workflow_id like 'approve-invoice:${id}:%'`);
  const engineState = async (id: string) => ({
    workflow: await workflowRun(id),
    namespace: await ask("temporal", "select encode(id, 'hex') from namespaces where name = 'default'"),
    versions: [await ask("temporal", "select curr_version from schema_version"), await ask("temporal_visibility", "select curr_version from schema_version")],
  });
  const bridge = () => docker("inspect", "--format", "{{.Id}}", container("bridge"));

  test("a release leaves the engine's data as it is, and a waiting approval is decided by the new bridge (criterion 15)", async ({ browser }) => {
    const { page, invoice } = await waitingInvoice(browser, "Release");
    const id = idOf(invoice);
    const before = { engine: await engineState(id), deadlines: await taskDeadlines(id), bridge: await bridge() };
    expect(before.engine.workflow).toMatch(/^[0-9a-f]{32}$/);

    await local("again");
    expect(await bridge()).not.toBe(before.bridge);
    expect(await engineState(id)).toEqual(before.engine);
    await approve(page, invoice);
    expect(await taskDeadlines(id)).toBe(before.deadlines);
  });

  test("an approval outlives the loss of the engine's data and keeps its deadlines (criterion 20)", async ({ browser }) => {
    const { page, invoice } = await waitingInvoice(browser, "Loss");
    const id = idOf(invoice);
    const before = { workflow: await workflowRun(id), deadlines: await taskDeadlines(id) };

    await local("up");
    // The bridge looks for lost workflows every 20 seconds here (compose.local.yaml).
    await expect.poll(() => workflowRun(id), { timeout: 90_000, intervals: [2_000] }).toMatch(/^[0-9a-f]{32}$/);
    expect(await workflowRun(id)).not.toBe(before.workflow);
    await approve(page, invoice);
    expect(await taskDeadlines(id)).toBe(before.deadlines);
  });
});
