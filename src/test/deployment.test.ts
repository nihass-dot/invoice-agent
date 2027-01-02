import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Spec 006: what compose.yaml, the Dockerfiles and the workflows promise, checked without starting anything.

type Service = {
  image: string;
  environment?: Record<string, string | null>;
  networks: string[];
  ports?: string[];
  labels?: Record<string, string>;
  restart: string;
  healthcheck?: { test: string[] };
  read_only: boolean;
  cap_drop: string[];
  init?: boolean;
  stop_grace_period?: string;
  deploy: { resources: { limits: { cpus: string; memory: string }; reservations?: { memory: string } } };
  depends_on?: Record<string, { condition: string }>;
};
type Network = { internal?: boolean; external?: boolean } | null;
type Job = { if?: string; needs?: string[]; permissions?: Record<string, string>; steps: { uses?: string; run?: string }[]; services?: Record<string, { image: string }> };
type Workflow = { permissions: Record<string, string>; jobs: Record<string, Job> };

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const compose = parse(read("deploy/compose.yaml"), { merge: true }) as { services: Record<string, Service>; networks: Record<string, Network> };
const services = Object.entries(compose.services);
const ONCE = ["temporal-schema", "temporal-namespace"];
const lasting = services.filter(([name]) => !ONCE.includes(name));
/** Only waits for its nightly task, so there is nothing to ask it. */
const WAITING = "backup";

const DOCKERFILES = ["Dockerfile", "services/agents/Dockerfile", "services/bridge/Dockerfile", "jobs/backup/Dockerfile"];
const WORKFLOWS = readdirSync(join(process.cwd(), ".github/workflows")).sort().map((name) => ({ name, text: read(`.github/workflows/${name}`) }));
const ci = parse(read(".github/workflows/ci.yml")) as Workflow;

/** The variables a part is given, by the name they have on the server. */
const given = (service: Service) => [...JSON.stringify([service.environment, service.image, service.labels]).matchAll(/\$\{(\w+)/g)].map((match) => match[1]!);
const megabytes = (size: string) => Number(/^(\d+)M$/.exec(size)![1]);

describe("images", () => {
  it("uses no image without an exact version", () => {
    const pinned = /^[\w./-]+:[\w.-]*\d+\.\d+[\w.-]*@sha256:[0-9a-f]{64}$/;
    const foreign = services.map(([, service]) => service.image).filter((image) => !image.startsWith("ghcr.io/nihass-dot/"));
    const bases = DOCKERFILES.flatMap((path) => [...read(path).matchAll(/^FROM (?:--platform=\S+ )?(\S+)/gm)].map((match) => match[1]!));
    const inCi = [
      ...Object.values(ci.jobs).flatMap((job) => Object.values(job.services ?? {}).map((service) => service.image)),
      ...[...read(".github/workflows/ci.yml").matchAll(/\b(?:tonistiigi\/binfmt|moby\/buildkit)\S*/g)].map((match) => match[0]),
    ];
    expect(foreign.length).toBeGreaterThan(3);
    expect(bases).toHaveLength(8);
    expect(inCi).toHaveLength(3);
    expect([...foreign, ...bases, ...inCi].filter((image) => !pinned.test(image))).toEqual([]);
  });

  it("tags our images with the commit SHA", () => {
    const ours = services.map(([, service]) => service.image).filter((image) => image.startsWith("ghcr.io/nihass-dot/"));
    expect(ours).toEqual([
      "ghcr.io/nihass-dot/approval-desk-web:${SOURCE_COMMIT:?}-production",
      "ghcr.io/nihass-dot/approval-desk-agent:${SOURCE_COMMIT:?}",
      "ghcr.io/nihass-dot/approval-desk-bridge:${SOURCE_COMMIT:?}",
      "ghcr.io/nihass-dot/approval-desk-backup:${SOURCE_COMMIT:?}",
    ]);
    for (const text of [read("deploy/compose.yaml"), ...DOCKERFILES.map(read)]) expect(text).not.toMatch(/:latest\b/);
  });

  it("runs ours as a normal user, and lets only listed files into the build", () => {
    for (const path of DOCKERFILES) {
      const last = read(path).split(/^FROM /m).at(-1)!;
      expect(last, path).toMatch(/^USER (node|agent|postgres)\r?$/m);
      const ignore = read(path.replace("Dockerfile", ".dockerignore")).split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
      expect(ignore[0], path).toBe("*");
      expect(ignore.at(-1), path).toBe("**/.env*");
    }
  });

  it("puts no secret into a build", () => {
    const args = DOCKERFILES.flatMap((path) => [...read(path).matchAll(/^ARG (\w+)/gm)].map((match) => match[1]));
    expect(args).toEqual(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_APP_URL", "NEXT_DEPLOYMENT_ID", "TARGETARCH", "AGE", "RCLONE"]);
  });
});

describe("secrets", () => {
  const SECRETS: Record<string, string[]> = {
    web: ["REDIS_PASSWORD"],
    redis: ["REDIS_PASSWORD"],
    agent: ["AGENT_SERVICE_TOKEN", "PROVIDER_API_KEY"],
    bridge: ["SUPABASE_SERVICE_ROLE_KEY", "AGENT_SERVICE_TOKEN", "BRIDGE_PING_URL", "BRIDGE_MAIL_API_KEY"],
    backup: ["PGPASSWORD", "SUPABASE_S3_KEY_ID", "SUPABASE_S3_SECRET", "BACKUP_B2_KEY", "BACKUP_PING_URL"],
    temporal: ["TEMPORAL_DB_PASSWORD"],
    "temporal-db": ["TEMPORAL_DB_PASSWORD"],
    "temporal-schema": ["TEMPORAL_DB_PASSWORD"],
    "temporal-namespace": [],
  };
  const all = new Set(Object.values(SECRETS).flat());

  it("gives each part only the secrets of spec 006 rule 11", () => {
    const handed = Object.fromEntries(services.map(([name, service]) => [name, [...new Set(given(service))].filter((variable) => all.has(variable)).sort()]));
    expect(handed).toEqual(Object.fromEntries(Object.entries(SECRETS).map(([name, secrets]) => [name, [...secrets].sort()])));
    expect(read("deploy/compose.yaml")).not.toMatch(/^\s*env_file:/m); // it would hand over everything at once
  });

  it("writes no secret down: a setting that looks like one takes its value from the server", () => {
    for (const [name, service] of services) {
      for (const [setting, value] of Object.entries(service.environment ?? {})) {
        if (/TOKEN|KEY|SECRET|PASSWORD|PWD|PING_URL/.test(setting)) expect(value, `${name} ${setting}`).toMatch(/^\$\{\w+:[?-]\}$/);
      }
    }
  });

  it("lists every name that the server must know, and no value", () => {
    const lines = read("deploy/.env.example").split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
    expect(lines.filter((line) => !/^\w+=$/.test(line))).toEqual([]);
    const fromCoolify = ["SOURCE_COMMIT", "COOLIFY_RESOURCE_UUID"];
    const needed = new Set([...read("deploy/compose.yaml").matchAll(/\$\{(\w+):/g)].map((match) => match[1]!).filter((name) => !fromCoolify.includes(name)));
    expect(lines.map((line) => line.slice(0, -1)).sort()).toEqual([...needed].sort());
  });

  it("has no fake provider, marker or short clock in the production settings", () => {
    expect(read("deploy/compose.yaml")).not.toMatch(/\bfake\b|EXTRACTION_FAKE_MARKERS|WORKFLOW_TIME_SCALE/i);
    expect(compose.services.agent!.environment!.EXTRACTION_PROVIDER).toBe("gemini");
    expect(read("services/bridge/Dockerfile")).toMatch(/NODE_ENV=production/);
  });
});

describe("the network", () => {
  it("lets only these parts talk to each other", () => {
    const members = Object.fromEntries(Object.keys(compose.networks).map((network) => [network, services.filter(([, service]) => service.networks.includes(network)).map(([name]) => name).sort()]));
    expect(members).toEqual({
      proxy: ["web"],
      "web-redis": ["redis", "web"],
      "bridge-agent": ["agent", "bridge"],
      "bridge-temporal": ["bridge", "temporal", "temporal-namespace"],
      "temporal-db": ["temporal", "temporal-db", "temporal-schema"],
      "agent-internet": ["agent"],
      "bridge-internet": ["bridge"],
      "backup-internet": ["backup"],
    });
  });

  it("gives the internet only to the web app, the agent, the bridge and the backup", () => {
    const open = Object.entries(compose.networks).filter(([, network]) => !network?.internal).map(([name]) => name);
    expect(open).toEqual(["proxy", "agent-internet", "bridge-internet", "backup-internet"]);
  });

  it("gives only the web app a public address, and publishes no port", () => {
    expect(services.filter(([, service]) => service.labels).map(([name]) => name)).toEqual(["web"]);
    expect(services.filter(([, service]) => service.ports).map(([name]) => name)).toEqual([]);
    const local = parse(read("deploy/compose.local.yaml"), { logLevel: "silent" }) as { services: Record<string, { ports?: string[] }> };
    expect(Object.values(local.services).flatMap((service) => service.ports ?? [])).toEqual(["127.0.0.1:3000:3000"]);
  });
});

describe("the laptop's variant, which CI starts", () => {
  const local = parse(read("deploy/compose.local.yaml"), { logLevel: "silent" }) as { services: Record<string, object>; networks: Record<string, unknown> };

  it("changes no network but the proxy's, and loosens no part: so what CI proves is true for the server", () => {
    expect(Object.keys(local.networks)).toEqual(["proxy"]);
    for (const [name, service] of Object.entries(local.services)) {
      const others = Object.keys(service).filter((key) => !["image", "environment", "ports", "extra_hosts", "profiles"].includes(key));
      expect(others, name).toEqual([]);
    }
  });
});

describe("running", () => {
  it("every part is limited, read-only and without rights", () => {
    for (const [name, service] of services) {
      expect(service.read_only, name).toBe(true);
      expect(service.cap_drop, name).toEqual(["ALL"]);
      expect(Number(service.deploy.resources.limits.cpus), name).toBeGreaterThan(0);
      expect(megabytes(service.deploy.resources.limits.memory), name).toBeGreaterThan(0);
    }
  });

  it("the limits fit the smallest server, beside Coolify", () => {
    const total = lasting.reduce((sum, [, service]) => sum + megabytes(service.deploy.resources.limits.memory), 0);
    expect(total).toBeLessThanOrEqual(8192 - 2048 - 1024); // 8 GB, less 2 GB for Coolify and 1 GB for the system
  });

  it("every lasting part has a health check and starts again by itself", () => {
    for (const [name, service] of lasting) {
      if (name !== WAITING) expect(service.healthcheck?.test.length, name).toBeGreaterThan(1);
      expect(service.restart, name).toBe("unless-stopped");
    }
    for (const name of ONCE) expect(compose.services[name]!.restart).toBe("no");
  });

  it("checks the web app and the agent at /healthz, and the bridge by its heartbeat", () => {
    const check = (name: string) => compose.services[name]!.healthcheck!.test.join(" ");
    expect(check("web")).toContain("http://127.0.0.1:3000/healthz");
    expect(check("agent")).toContain("http://127.0.0.1:8001/healthz");
    const bridge = compose.services.bridge!;
    expect(check("bridge")).toBe(`CMD node src/healthcheck.ts ${bridge.environment!.BRIDGE_HEARTBEAT_DIR}`);
    expect(bridge.init).toBe(true); // the check cannot end process 1
  });

  it("gives each part time to finish", () => {
    expect(["web", "agent", "bridge"].map((name) => compose.services[name]!.stop_grace_period)).toEqual(["30s", "50s", "60s"]);
  });

  it("starts the bridge only after the agent and a prepared engine", () => {
    expect(compose.services.bridge!.depends_on).toEqual({ agent: { condition: "service_healthy" }, "temporal-namespace": { condition: "service_completed_successfully" } });
    expect(compose.services.temporal!.depends_on).toEqual({ "temporal-schema": { condition: "service_completed_successfully" } });
    expect(compose.services.temporal!.environment!.NUM_HISTORY_SHARDS).toBe("512");
  });
});

describe("the workflows", () => {
  it("publishes images only from main, after every other job, and only that job may write packages", () => {
    const { publish, ...others } = ci.jobs;
    expect(ci.permissions).toEqual({ contents: "read" });
    expect(publish!.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect([...publish!.needs!].sort()).toEqual(Object.keys(others).sort());
    expect(publish!.permissions).toEqual({ contents: "read", packages: "write" });
    expect(Object.values(others).filter((job) => job.permissions)).toEqual([]);
    expect(JSON.stringify(others)).not.toMatch(/--push|docker push|docker login/);
  });

  it("pins every action that is not GitHub's or our own to a commit", () => {
    const used = WORKFLOWS.flatMap(({ text }) => [...text.matchAll(/uses:\s*(\S+)/g)].map((match) => match[1]!));
    expect(used.length).toBeGreaterThan(5);
    expect(used.filter((action) => !action.startsWith("actions/") && !action.startsWith("./.github/") && !/@[0-9a-f]{40}$/.test(action))).toEqual([]);
  });

  it("every one starts with the right to read only", () => {
    for (const { name, text } of WORKFLOWS) expect((parse(text) as Workflow).permissions, name).toEqual({ contents: "read" });
  });

  it("never deploys: a person does", () => {
    for (const { name, text } of WORKFLOWS) expect(text, name).not.toMatch(/api\/v1\/deploy|supabase db push|COOLIFY/);
  });
});

it("the image check is a script that Linux can run", () => {
  expect(execFileSync("git", ["ls-files", "--stage", "deploy/check-images.sh"], { encoding: "utf8" })).toMatch(/^100755 /);
});
