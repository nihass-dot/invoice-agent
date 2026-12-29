// CI check without an engine: bundling fails if a workflow imports something its sandbox forbids.
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";

await bundleWorkflowCode({ workflowsPath: fileURLToPath(new URL("./workflows.mjs", import.meta.url)) });
console.log("workflows bundle cleanly");
