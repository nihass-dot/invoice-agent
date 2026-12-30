// `npm run check-settings`. The relay is not started here on purpose: without a workflow engine (task T5) there is
// nobody to deliver to, and work marked as delivered would be lost.
import { readConfig } from "./config.ts";

const settings = readConfig();
if (settings.ok) {
  process.stdout.write("bridge: settings are complete. The workflow engine is not connected yet (spec 004 T5).\n");
} else {
  process.stdout.write(`bridge: missing or invalid settings: ${settings.problems.join(", ")}\n`);
  process.exitCode = 2;
}
