import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.ts";

const good = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "key-value-1",
  AGENT_SERVICE_URL: "http://127.0.0.1:8001",
  AGENT_SERVICE_TOKEN: "t".repeat(32),
  TEMPORAL_ADDRESS: "127.0.0.1:7233",
};

describe("settings", () => {
  it("accepts a complete set, with a default for the pace", () => {
    expect(readConfig(good)).toEqual({
      ok: true,
      config: {
        supabase: { url: good.SUPABASE_URL, serviceRoleKey: good.SUPABASE_SERVICE_ROLE_KEY },
        agent: { url: good.AGENT_SERVICE_URL, token: good.AGENT_SERVICE_TOKEN },
        temporal: { address: good.TEMPORAL_ADDRESS, namespace: "default" },
        pollMs: 1000,
        reconcileMs: 300_000,
        timeScale: 1,
      },
    });
  });

  it("treats a blank line in an env file as not set", () => {
    expect(readConfig({ ...good, BRIDGE_POLL_MS: "" })).toMatchObject({ ok: true, config: { pollMs: 1000 } });
  });

  it.each([
    ["SUPABASE_URL", "ftp://host"],
    ["SUPABASE_URL", "http://user:secret@host"],
    ["SUPABASE_SERVICE_ROLE_KEY", ""],
    ["AGENT_SERVICE_URL", "not a url"],
    ["AGENT_SERVICE_TOKEN", "short"],
    ["AGENT_SERVICE_TOKEN", `${"t".repeat(40)} x`],
    ["BRIDGE_POLL_MS", "5"],
    ["BRIDGE_POLL_MS", "soon"],
    ["BRIDGE_RECONCILE_MS", "0"],
    ["TEMPORAL_ADDRESS", "http://host:7233"],
    ["TEMPORAL_ADDRESS", ""],
    ["WORKFLOW_TIME_SCALE", "0"],
    ["WORKFLOW_TIME_SCALE", "2"],
  ])("names %s when it is %j, and no value", (name, value) => {
    expect(readConfig({ ...good, [name]: value })).toEqual({ ok: false, problems: [name] });
  });

  it("sends no reminders unless all it needs is set", () => {
    const mail = { BRIDGE_MAIL_API_KEY: "mail-key", BRIDGE_MAIL_FROM: "desk@example.com", BRIDGE_APP_URL: "https://desk.example.com" };
    expect(readConfig({ ...good, BRIDGE_MAIL_DAILY_CAP: "50" })).toMatchObject({ ok: true, config: { mail: undefined } });
    expect(readConfig({ ...good, ...mail })).toMatchObject({
      ok: true,
      config: { mail: { apiKey: "mail-key", from: "desk@example.com", appUrl: "https://desk.example.com", dailyCap: 200 } },
    });
    for (const name of Object.keys(mail)) expect(readConfig({ ...good, ...mail, [name]: "" })).toEqual({ ok: false, problems: [name] });
    expect(readConfig({ ...good, ...mail, BRIDGE_MAIL_FROM: "not an address" })).toEqual({ ok: false, problems: ["BRIDGE_MAIL_FROM"] });
  });

  it("refuses shorter waits in production, and only there", () => {
    const scaled = { ...good, WORKFLOW_TIME_SCALE: "0.01" };
    expect(readConfig(scaled)).toMatchObject({ ok: true, config: { timeScale: 0.01 } });
    expect(readConfig({ ...scaled, NODE_ENV: "production" })).toEqual({ ok: false, problems: ["WORKFLOW_TIME_SCALE"] });
    expect(readConfig({ ...good, NODE_ENV: "production" })).toMatchObject({ ok: true });
  });

  it("prepares the workflow's code for the image, which says where it is", () => {
    const folder = mkdtempSync(join(tmpdir(), "bundle-"));
    try {
      const file = join(folder, "workflow-bundle.js");
      const run = spawnSync(process.execPath, ["src/bundle.ts", file], { encoding: "utf8", timeout: 30_000 });
      expect(run.status, run.stderr).toBe(0);
      expect(readFileSync(file, "utf8")).toContain("approveInvoice");
    } finally {
      rmSync(folder, { recursive: true });
    }
    expect(readConfig({ ...good, BRIDGE_WORKFLOW_BUNDLE: "/app/workflow-bundle.js" })).toMatchObject({ ok: true, config: { workflowBundle: "/app/workflow-bundle.js" } });
  }, 35_000);

  it("the start command ends, with an error code, when there is no engine", () => {
    const run = spawnSync(process.execPath, ["src/main.ts"], { env: { PATH: process.env.PATH, ...good, TEMPORAL_ADDRESS: "127.0.0.1:9" }, encoding: "utf8", timeout: 30_000 });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("bridge: starting\nbridge: stopped: could not start, or broke down. Is the workflow engine running?\n");
    expect(run.stderr).toBe("");
  }, 35_000);

  it("the command prints names only, and says so with its exit code", () => {
    const run = (env: Record<string, string>) => spawnSync(process.execPath, ["src/main.ts", "--check"], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
    const bad = run({ ...good, AGENT_SERVICE_TOKEN: "short-secret" });
    expect(bad.status).toBe(2);
    expect(bad.stdout).toBe("bridge: missing or invalid settings: AGENT_SERVICE_TOKEN\n");
    const fine = execFileSync(process.execPath, ["src/main.ts", "--check"], { env: { PATH: process.env.PATH, ...good }, encoding: "utf8" });
    for (const value of Object.values(good)) expect(fine).not.toContain(value);
  }, 35_000);
});
