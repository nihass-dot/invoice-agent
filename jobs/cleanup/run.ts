// Spec 007: the cleanup command. Run with Node 22 (it strips the TypeScript types; no build step):
//   node jobs/cleanup/run.ts                 dry run: lists what it would remove, changes nothing
//   node jobs/cleanup/run.ts --apply         removes debris older than 24 hours
//   node jobs/cleanup/run.ts --grace-hours 48 --apply
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in its own environment. Exits 1 on any failure.
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../src/lib/db/database.types.ts";
import { DEFAULT_GRACE_HOURS, formatReport, graceProblem, runCleanup } from "./core.ts";
import { readCleanupEnv } from "./env.ts";
import { createCleanupRepo } from "./repo.ts";

function parseArgs(argv: string[]): { apply: boolean; graceHours: number } | string {
  let apply = false;
  let graceHours = DEFAULT_GRACE_HOURS;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") apply = true;
    else if (arg === "--grace-hours") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value)) return "--grace-hours needs a number";
      graceHours = value;
    } else return `unknown argument: ${arg}`;
  }
  return { apply, graceHours };
}

function print(lines: string[]) {
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === "string") {
    print([`cleanup: ${args}`]);
    return 2;
  }
  const settings = readCleanupEnv();
  if (!settings.ok) {
    print([`cleanup: missing or invalid settings: ${settings.missing.join(", ")}`]);
    return 2;
  }
  const problem = graceProblem(args.graceHours, settings.env.SUPABASE_URL);
  if (problem) {
    print([`cleanup: ${problem}`]);
    return 2;
  }

  const supabase = createClient<Database>(settings.env.SUPABASE_URL, settings.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const report = await runCleanup(createCleanupRepo(supabase), args);
  print(formatReport(report));
  return report.ok ? 0 : 1;
}

process.exitCode = await main();
