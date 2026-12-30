import { exec, execFile, spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { AGENT_TEST_TOKEN, AGENT_TEST_URL } from "./agent";

// A real Temporal server and the real bridge, against the local Supabase stack. Needs the Temporal CLI on the PATH and
// `npm ci` in `services/bridge`.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, look: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 60_000;
  while (!(await look())) {
    if (Date.now() > end) throw new Error(`Waited too long for ${what}`);
    await wait(300);
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });

/** The local stack's address and fixed key. Only the bridge is given the key: the app and the browser never see it. */
async function localStack() {
  const { stdout } = await promisify(exec)("npx supabase status -o json");
  const status = JSON.parse(stdout) as { API_URL: string; SERVICE_ROLE_KEY: string };
  if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(status.API_URL)) throw new Error("These tests only run against the local stack.");
  return { SUPABASE_URL: status.API_URL, SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY };
}

export type Engine = { stop: () => Promise<void> };

export async function startEngine(): Promise<Engine> {
  const running: ChildProcess[] = [];
  /** Starts a program and gives back what it says. It fails loudly when the program is missing or ends early. */
  const start = (command: string, args: string[], options: { cwd?: string; env?: Record<string, string> } = {}) => {
    const program = { said: "", ended: "" };
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk: Buffer) => (program.said += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (program.said += chunk.toString()));
    child.once("error", (error) => (program.ended = error.message));
    child.once("exit", (code) => (program.ended ||= `it ended with code ${code}`));
    running.push(child);
    return { check: () => { if (program.ended) throw new Error(`${command}: ${program.ended}\n${program.said.slice(-2000)}`); }, says: (words: string) => program.said.includes(words) };
  };
  /** The bridge first, so that it takes no more work. */
  const stop = async () => {
    for (const child of running.splice(0).reverse()) {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) continue;
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([gone, wait(15_000).then(() => child.kill("SIGKILL"))]);
    }
  };

  try {
    const [stack, port] = await Promise.all([localStack(), freePort()]);
    const address = `127.0.0.1:${port}`;
    const temporal = start("temporal", ["server", "start-dev", "--ip", "127.0.0.1", "--port", String(port), "--headless", "--log-level", "error"]);
    await until("Temporal to start", async () => {
      temporal.check();
      return promisify(execFile)("temporal", ["operator", "namespace", "describe", "default", "--address", address]).then(() => true, () => false);
    });
    const bridge = start(process.execPath, ["src/main.ts"], {
      cwd: join(process.cwd(), "services", "bridge"),
      // 0.01: the waits between attempts take seconds, and the 48 hours to decide still take half an hour.
      env: { ...stack, AGENT_SERVICE_URL: AGENT_TEST_URL, AGENT_SERVICE_TOKEN: AGENT_TEST_TOKEN, TEMPORAL_ADDRESS: address, BRIDGE_POLL_MS: "200", WORKFLOW_TIME_SCALE: "0.01" },
    });
    await until("the bridge to start", async () => {
      bridge.check();
      return bridge.says("bridge: running");
    });
    return { stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
