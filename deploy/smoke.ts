// After every release: `node deploy/smoke.ts --url https://<domain> --sha <released commit>`. Changes nothing.
// `--full` also takes an invented invoice from upload to approved. It writes data, so it refuses any other computer.
// Run it from outside the server, or the closed ports prove nothing.
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { checkSite, isThisComputer } from "./site.ts";

const say = (line: string) => process.stdout.write(`${line}\n`);
const stop = (why: string): never => {
  say(why);
  process.exit(2);
};

const { values } = parseArgs({ options: { url: { type: "string" }, sha: { type: "string" }, full: { type: "boolean" } } });
if (!values.url || !URL.canParse(values.url)) stop("Say which site: --url https://<domain>");
if (!/^[0-9a-f]{40}$/.test(values.sha ?? "")) stop("Say which commit was released, all 40 characters: --sha <commit>");
const site = new URL(values.url!);
if (values.full && !isThisComputer(site)) stop("--full writes data, so it only runs against this computer.");

const checks = await checkSite(site, values.sha!);
for (const check of checks) say(`${check.ok ? "ok    " : "FAILED"} ${check.name}`);
if (checks.some((check) => !check.ok)) process.exit(1);

if (values.full) {
  const { status } = spawnSync("npx playwright test --config deploy/playwright.config.ts", { shell: true, stdio: "inherit" });
  process.exit(status ?? 1);
}
