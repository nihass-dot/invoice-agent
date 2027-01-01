// The container's health check: `node src/healthcheck.ts <folder of the heartbeat files>`. Exit code 0 means ready.
// Docker only marks a container as unhealthy and never restarts it for that. So a bridge that hangs is ended here, and
// its restart policy starts it again. One that merely cannot reach the database or the engine is left alone.
import { beatingProcess, readHealth } from "./heartbeat.ts";

const dir = process.argv[2] ?? "";
const health = readHealth(dir);
if (health === "hung") process.kill(beatingProcess(dir), "SIGKILL"); // it would not answer a polite signal
process.exitCode = health === "ready" ? 0 : 1;
