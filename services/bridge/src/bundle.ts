// `node src/bundle.ts <file>` prepares the workflow's code once, while the image is built. Otherwise the worker does it at every
// start, with a compiler that first unpacks itself into a folder it may write to and run from. A locked container has none.
import { writeFileSync } from "node:fs";
import { bundleWorkflowCode } from "@temporalio/worker";
import { WORKFLOWS_PATH } from "./temporal.ts";

const { code } = await bundleWorkflowCode({ workflowsPath: WORKFLOWS_PATH });
writeFileSync(process.argv[2]!, code);
