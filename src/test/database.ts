import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Makes a run look `minutes` old, by running SQL inside the LOCAL Supabase database container (project id `invoice`).
 * Rows in `invoice_extractions` cannot be written by any app role, and waiting five real minutes for a stale-run test
 * is not practical, so the test harness reaches the local database the way a developer would with `psql`.
 * Never points at a hosted project: it only talks to the Docker container of the local stack.
 */
export async function ageRun(runId: string, minutes: number): Promise<void> {
  if (!UUID.test(runId) || !Number.isInteger(minutes)) throw new Error("ageRun: bad arguments");
  await run("docker", [
    "exec",
    "supabase_db_invoice",
    "psql",
    "-U",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `update public.invoice_extractions set started_at = now() - interval '${minutes} minutes' where id = '${runId}'`,
  ]);
}
