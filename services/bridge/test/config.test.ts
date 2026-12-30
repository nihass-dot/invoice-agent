import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.ts";

const good = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "key-value-1",
  AGENT_SERVICE_URL: "http://127.0.0.1:8001",
  AGENT_SERVICE_TOKEN: "t".repeat(32),
};

describe("settings", () => {
  it("accepts a complete set, with a default for the pace", () => {
    expect(readConfig(good)).toEqual({
      ok: true,
      config: {
        supabase: { url: good.SUPABASE_URL, serviceRoleKey: good.SUPABASE_SERVICE_ROLE_KEY },
        agent: { url: good.AGENT_SERVICE_URL, token: good.AGENT_SERVICE_TOKEN },
        pollMs: 1000,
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
  ])("names %s when it is %j, and no value", (name, value) => {
    expect(readConfig({ ...good, [name]: value })).toEqual({ ok: false, problems: [name] });
  });

  it("the command prints names only, and says so with its exit code", () => {
    const run = (env: Record<string, string>) => spawnSync(process.execPath, ["src/main.ts"], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
    const bad = run({ ...good, AGENT_SERVICE_TOKEN: "short-secret" });
    expect(bad.status).toBe(2);
    expect(bad.stdout).toBe("bridge: missing or invalid settings: AGENT_SERVICE_TOKEN\n");
    const fine = execFileSync(process.execPath, ["src/main.ts"], { env: { PATH: process.env.PATH, ...good }, encoding: "utf8" });
    for (const value of Object.values(good)) expect(fine).not.toContain(value);
  });
});
