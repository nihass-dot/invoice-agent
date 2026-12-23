import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

/** The real agent service, started with the fake provider, for integration tests. */
export type RunningAgent = { url: string; token: string; stop: () => Promise<void> };

const AGENT_DIR = join(process.cwd(), "services", "agents");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** The Python to run: `AGENT_PYTHON`, else the service's own virtualenv, else `python3` (CI installs the packages). */
function pythonPath(): string {
  const venv = join(AGENT_DIR, ".venv", "bin", "python");
  return process.env.AGENT_PYTHON ?? (existsSync(venv) ? venv : "python3");
}

export async function startAgent(): Promise<RunningAgent> {
  const port = await freePort();
  const token = randomBytes(24).toString("hex"); // 48 characters, printable
  let stderr = "";
  const child: ChildProcess = spawn(
    pythonPath(),
    ["-m", "uvicorn", "--factory", "agent_service.main:create_app", "--host", "127.0.0.1", "--port", String(port)],
    {
      cwd: AGENT_DIR,
      env: { ...process.env, AGENT_SERVICE_TOKEN: token, EXTRACTION_PROVIDER: "fake" },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
  });
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (exited) return;
    const done = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    await done;
  };

  for (let attempt = 0; attempt < 150; attempt++) {
    if (exited) throw new Error(`The agent exited while starting:\n${stderr}`);
    try {
      const response = await fetch(`${url}/healthz`);
      if (response.ok) return { url, token, stop };
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await stop();
  throw new Error(`The agent did not become healthy within 30 seconds:\n${stderr}`);
}
