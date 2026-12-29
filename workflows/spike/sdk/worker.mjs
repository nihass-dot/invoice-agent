import { fileURLToPath } from "node:url";
import { NativeConnection, Worker } from "@temporalio/worker";

const [address, stubUrl] = process.argv.slice(2);
const worker = await Worker.create({
  connection: await NativeConnection.connect({ address }),
  taskQueue: "spike-sdk",
  workflowsPath: fileURLToPath(new URL("./workflows.mjs", import.meta.url)),
  activities: {
    // The secret is added here, in the worker, so it never reaches the workflow history.
    async call(step, id) {
      const response = await fetch(`${stubUrl}/${step}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer spike-secret" },
        body: JSON.stringify({ id }),
      });
      if (!response.ok) throw new Error(`${step} answered ${response.status}`);
      return response.json();
    },
  },
});
console.log("READY");
await worker.run();
