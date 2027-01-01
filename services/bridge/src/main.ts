// `npm start` runs the bridge until it gets SIGINT or SIGTERM. `npm run check-settings` only looks at the settings.
import { readConfig } from "./config.ts";
import { quietRuntime, runBridge } from "./worker.ts";

const say = (words: string) => process.stdout.write(`bridge: ${words}\n`);

const settings = readConfig();
if (!settings.ok) {
  say(`missing or invalid settings: ${settings.problems.join(", ")}`);
  process.exitCode = 2;
} else if (process.argv.includes("--check")) {
  say("settings are complete");
} else {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => stop.abort());
  const end = quietRuntime(say);
  say("starting");
  try {
    await runBridge(settings.config, stop.signal, () => say("running"), say);
    say("stopped");
  } catch {
    // Not the error itself: it may hold an address or more. Whatever supervises the process starts it again.
    say("stopped: could not start, or broke down. Is the workflow engine running?");
    process.exitCode = 1;
  }
  await end();
}
