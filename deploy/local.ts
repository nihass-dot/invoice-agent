// The whole stack in containers on a laptop, as on the server, against the local Supabase stack and the fake provider.
//   node deploy/local.ts up [commit]   builds that commit (default: the last one) and starts it with an empty Temporal
//   node deploy/local.ts again [commit]   the same, but Temporal keeps its data: what a release does on the server
//   node deploy/local.ts down          stops everything and deletes its data. Supabase is not touched.
// It builds what is committed, never the files as they lie here: so an .env file cannot get in, and the previous release
// can be tried the same way. The web image of a release cannot be used for that, it has production's address inside.
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readStack } from "../jobs/demo/env.ts";
import { PROJECT } from "./parts.ts";

const SITE = "http://localhost:3000";
/** Everything with a health check. The web app works without Redis, so nothing else would notice that it is unwell. */
const LASTING = ["web", "redis", "agent", "bridge", "temporal", "temporal-db"];
const READY_WITHIN_MS = 240_000;

const say = (line: string) => process.stdout.write(`${line}\n`);
const answers = (url: string) => fetch(url).then(() => true, () => false);

function docker(args: string[], options: { env?: Record<string, string>; input?: Buffer } = {}): void {
  const { status } = spawnSync("docker", args, {
    env: { ...process.env, ...options.env },
    input: options.input,
    stdio: [options.input ? "pipe" : "ignore", "inherit", "inherit"],
  });
  if (status !== 0) throw new Error(`docker ${args[0]} failed`);
}

function git(...args: string[]): Buffer {
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], { maxBuffer: 256 * 1024 * 1024 });
}

const down = ({ keepData = false } = {}) => docker(["compose", "--project-name", PROJECT, "down", "--remove-orphans", ...(keepData ? [] : ["--volumes"])]);

/** `folder` is the image's build context in the repository. */
function build(tag: string, commit: string, folder: string, buildArgs: Record<string, string> = {}): void {
  const given = Object.entries(buildArgs).flatMap(([name, value]) => ["--build-arg", `${name}=${value}`]);
  docker(["build", "--tag", tag, ...given, "-"], { input: git("archive", "--format=tar", `${commit}:${folder}`) });
}

/** Fails when a container cannot open `url`. Any answer will do. */
function requireFromContainer(image: string, url: string): void {
  try {
    docker(["run", "--rm", "--add-host", "host.docker.internal:host-gateway", image, "node", "-e", "fetch(process.argv[1]).then(() => process.exit(0), () => process.exit(1))", url]);
  } catch {
    throw new Error(`A container cannot reach the local Supabase at ${url}. Does a firewall on this computer stop it?`);
  }
}

async function waitUntilReady(): Promise<void> {
  const end = Date.now() + READY_WITHIN_MS;
  const healthy = () => {
    const list = execFileSync("docker", ["compose", "--project-name", PROJECT, "ps", "--format", "{{.Service}} {{.Health}}"], { encoding: "utf8" });
    return LASTING.every((part) => list.split(/\r?\n/).includes(`${part} healthy`));
  };
  while (!healthy()) {
    if (Date.now() > end) throw new Error(`Not ready in time. Look with: docker compose --project-name ${PROJECT} ps --all`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

async function up(revision: string, { keepData = false } = {}): Promise<void> {
  const stack = await readStack(); // refuses anything but the local Supabase stack
  const commit = git("rev-parse", "--verify", `${revision}^{commit}`).toString().trim();
  // The same place for a container and for the browser, see compose.local.yaml.
  const supabaseUrl = stack.url.replace(/127\.0\.0\.1|localhost/, "host.docker.internal");
  if (!(await answers(supabaseUrl))) throw new Error(`This computer cannot open ${supabaseUrl}. On Linux, add this line to /etc/hosts: 127.0.0.1 host.docker.internal`);
  // Throwaway, and the same each time, so that `again` has the password of the database that is there.
  const madeUp = (name: string) => createHmac("sha256", stack.serviceRoleKey).update(name).digest("hex");

  down({ keepData });
  build(`approval-desk-agent:${commit}`, commit, "services/agents");
  build(`approval-desk-bridge:${commit}`, commit, "services/bridge");
  requireFromContainer(`approval-desk-bridge:${commit}`, supabaseUrl);
  build(`approval-desk-web:${commit}-local`, commit, "", {
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.publishableKey,
    NEXT_PUBLIC_APP_URL: SITE,
    NEXT_DEPLOYMENT_ID: commit,
  });
  docker(["compose", "--project-name", PROJECT, "-f", "deploy/compose.yaml", "-f", "deploy/compose.local.yaml", "up", "--detach"], {
    env: {
      SOURCE_COMMIT: commit,
      COOLIFY_RESOURCE_UUID: PROJECT,
      APP_DOMAIN: "localhost",
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: stack.serviceRoleKey,
      AGENT_SERVICE_TOKEN: madeUp("AGENT_SERVICE_TOKEN"),
      PROVIDER_API_KEY: "not-used",
      REDIS_PASSWORD: madeUp("REDIS_PASSWORD"),
      TEMPORAL_DB_PASSWORD: madeUp("TEMPORAL_DB_PASSWORD"),
      BRIDGE_POLL_MS: "1000",
      BRIDGE_PING_URL: "",
      BRIDGE_MAIL_API_KEY: "",
      BRIDGE_MAIL_FROM: "",
      BRIDGE_APP_URL: "",
    },
  });
  await waitUntilReady();
  say(`Ready: ${SITE}\nCheck it: node deploy/smoke.ts --url ${SITE} --sha ${commit} --full`);
}

const [command, revision = "HEAD"] = process.argv.slice(2);
try {
  if (command === "up") await up(revision);
  else if (command === "again") await up(revision, { keepData: true });
  else if (command === "down") down();
  else throw new Error("Say what to do: up [commit], again [commit], or down");
} catch (error) {
  // Our own words, and those of readStack. Docker and git have already said theirs.
  say(error instanceof Error ? error.message : "Something went wrong.");
  process.exitCode = 1;
}
