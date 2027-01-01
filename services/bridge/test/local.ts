// What the integration tests need from this computer: the local Supabase stack, a Temporal server, the agent service.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

export const url = process.env.SUPABASE_URL ?? "";
export const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const container = process.env.SUPABASE_DB_CONTAINER ?? "supabase_db_invoice";

export function requireLocalStack(): void {
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see README.md) to run these tests.");
  if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(`${url}/`)) throw new Error("These tests only run against the local stack.");
}

/** As the database's owner, in the local container: setting up needs rights that no key has. */
const psql = ["exec", "-i", container, "psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"];
export const sql = (text: string) => execFileSync("docker", psql, { input: text, encoding: "utf8" }).trim();

/** The same without holding up the tests beside this one. */
export const ask = (text: string) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile("docker", psql, (error, stdout) => (error ? reject(error) : resolve(stdout.trim())));
    child.stdin!.end(text);
  });

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });

export async function until<T>(what: string, look: () => T | Promise<T>, ms = Number(process.env.TEST_WAIT_MS ?? 45_000)): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited too long for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

/** Everything these tests started. Ending them does not depend on whether they ever got ready. */
const running: (() => Promise<void>)[] = [];
export const stopAll = () => Promise.allSettled(running.splice(0).reverse().map((stop) => stop()));

type Options = { cwd?: string; env?: Record<string, string>; heard?: (text: string) => void };

async function run(command: string, args: string[], options: Options, ready: () => Promise<boolean>, startsWithin = 30_000) {
  let output = "";
  let gone = false;
  const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk: Buffer) => options.heard?.(chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output = (output + chunk.toString()).slice(-2000)));
  child.once("error", (error) => ((gone = true), (output += error.message)));
  child.once("exit", () => (gone = true));
  /** Like a crash: no chance to finish anything. */
  const kill = () => new Promise<void>((resolve) => (gone ? resolve() : (child.once("exit", () => resolve()), child.kill("SIGKILL"))));
  const stop = () =>
    new Promise<void>((resolve) => {
      if (gone) return resolve();
      const force = setTimeout(() => child.kill("SIGKILL"), 20_000);
      child.once("exit", () => (clearTimeout(force), resolve()));
      child.kill("SIGTERM");
    });
  running.push(stop);
  await until(`${command} to start`, () => {
    if (gone) throw new Error(`${command} ended while starting:\n${output}`);
    return ready().catch(() => false);
  }, startsWithin);
  return { stop, kill };
}

/** `data`: a file to keep everything in, so that a second start (at the same `port`) goes on where the first one stopped. */
export async function startTemporal(ready: (address: string) => Promise<boolean>, { data, port }: { data?: string; port?: number } = {}) {
  const at = port ?? (await freePort());
  const address = `127.0.0.1:${at}`;
  const args = ["server", "start-dev", "--ip", "127.0.0.1", "--port", String(at), "--headless", "--log-level", "error"];
  // It does not take backslashes.
  if (data) args.push("--db-filename", data.replaceAll("\\", "/"));
  return { address, port: at, ...(await run("temporal", args, {}, () => ready(address))) };
}

/** The bridge as it runs for real: its own process, with its settings in the environment. */
export async function startBridge(env: Record<string, string>) {
  const said: string[] = [];
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const heard = (text: string) => void said.push(...text.split("\n").filter(Boolean));
  return { said, ...(await run(process.execPath, ["src/main.ts"], { cwd, env, heard }, async () => said.includes("bridge: running"), 60_000)) };
}

/** The real agent service with the fake provider. A comment line in a PDF picks its answer (services/agents/README.md). */
export async function startAgent() {
  const cwd = fileURLToPath(new URL("../../agents/", import.meta.url));
  const own = [`${cwd}.venv/bin/python`, `${cwd}.venv/Scripts/python.exe`].find((path) => existsSync(path));
  const port = await freePort();
  const agent = { url: `http://127.0.0.1:${port}`, token: "t".repeat(40) };
  const env = { AGENT_SERVICE_TOKEN: agent.token, EXTRACTION_PROVIDER: "fake", EXTRACTION_FAKE_MARKERS: "1", AGENT_MAX_PER_MINUTE: "600" };
  const args = ["-m", "uvicorn", "--factory", "agent_service.main:create_app", "--host", "127.0.0.1", "--port", String(port)];
  const { stop } = await run(process.env.AGENT_PYTHON ?? own ?? "python3", args, { cwd, env }, async () => (await fetch(`${agent.url}/healthz`)).ok);
  return { ...agent, stop };
}

/** A small valid PDF. `note` makes it a different file, and may be a marker for the fake provider. */
export function pdf(note: string, unique: string): Uint8Array {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  let out = `%PDF-1.4\n% ${note}\n% ${unique}\n`;
  const at = objects.map((object, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = out.length;
  out += `xref\n0 4\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}`;
  return new TextEncoder().encode(`${out}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
