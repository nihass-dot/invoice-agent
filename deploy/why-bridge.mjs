// For CI, after a failure (say-state.sh): starts the bridge's worker once in a container of its own, and prints the SDK's own
// words. The bridge itself never does: they can hold an address. Here everything is invented.
import { DefaultLogger, NativeConnection, Runtime, Worker } from "@temporalio/worker";

const say = (step, words = "") => console.log(`${step}: ${String(words).slice(0, 1_200)}`);
Runtime.install({ logger: new DefaultLogger("WARN", ({ level, message, meta }) => say(level, `${message} ${meta?.error ?? ""}`)) });
try {
  const connection = await NativeConnection.connect({ address: process.env.TEMPORAL_ADDRESS });
  say("connected");
  await Worker.create({ connection, namespace: "default", taskQueue: "why", workflowBundle: { codePath: process.env.BRIDGE_WORKFLOW_BUNDLE }, activities: {} });
  say("a worker can be made");
} catch (error) {
  say("failed", error.stack);
}
process.exit();
