import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StepError } from "../src/errors.ts";
import { createHeartbeat, readHealth, STALE_AFTER_MS, type Beat } from "../src/heartbeat.ts";
import { runRelay } from "../src/relay.ts";
import { fakeDb, fakeEngine } from "./helpers.ts";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "heartbeat-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Makes a beat look as if it happened `ms` ago. */
const age = (beat: Beat, ms: number) => {
  const then = new Date(Date.now() - ms);
  utimesSync(join(dir, beat), then, then);
};

/** One round of the real relay, with the claim answering or failing. */
async function oneRound(claim: () => unknown) {
  const stop = new AbortController();
  const { db } = fakeDb({ wf_claim_outbox: () => (stop.abort(), claim()) });
  const beat = createHeartbeat(dir);
  await runRelay({ db, engine: fakeEngine().engine, pollMs: 1, signal: stop.signal, alive: () => beat("alive"), healthy: () => beat("ready") });
}

describe("the heartbeat", () => {
  it("a good round is alive and ready", async () => {
    expect(readHealth(dir)).toBe("not ready");
    await oneRound(() => []);
    expect(readHealth(dir)).toBe("ready");
  });

  it("a failed round is alive but not ready", async () => {
    await oneRound(() => {
      throw new StepError("unavailable", true);
    });
    expect(readdirSync(dir)).toEqual(["alive"]);
    expect(readHealth(dir)).toBe("not ready");
  });

  it("is not ready when the last good round is long ago, and hung when the last round is", () => {
    const beat = createHeartbeat(dir);
    beat("alive");
    beat("ready");
    age("ready", STALE_AFTER_MS + 5_000);
    expect(readHealth(dir)).toBe("not ready");
    age("alive", STALE_AFTER_MS + 5_000);
    expect(readHealth(dir)).toBe("hung");
    beat("alive");
    expect(readHealth(dir)).toBe("not ready");
  });

  it("does not stop the work when the file cannot be written", () => {
    expect(() => createHeartbeat(join(dir, "missing"))("alive")).not.toThrow();
  });
});

describe("the health check command", () => {
  const check = () => spawnSync(process.execPath, ["src/healthcheck.ts", dir], { encoding: "utf8" }).status;

  it("succeeds only when the bridge is ready", () => {
    expect(check()).toBe(1);
    createHeartbeat(dir)("alive");
    expect(check()).toBe(1);
    createHeartbeat(dir)("ready");
    expect(check()).toBe(0);
  }, 30_000);

  it("ends a bridge that hangs, and leaves one alone that only fails", async () => {
    const bridge = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    const ended = new Promise((resolve) => bridge.once("exit", () => resolve("ended")));
    try {
      writeFileSync(join(dir, "alive"), String(bridge.pid));
      expect(check()).toBe(1);
      expect(bridge.exitCode ?? bridge.signalCode).toBeNull();
      age("alive", STALE_AFTER_MS + 5_000);
      expect(check()).toBe(1);
      expect(await ended).toBe("ended");
    } finally {
      bridge.kill("SIGKILL");
    }
    expect(existsSync(join(dir, "ready"))).toBe(false);
  }, 30_000);
});
