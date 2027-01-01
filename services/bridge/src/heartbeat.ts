// Two files whose age says how the relay is doing: `alive` at the start and after every round, `ready` only after a good one. So the
// bridge can be checked from inside its container without opening a port (spec 006 rule 17).
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Beat = "alive" | "ready";
/** A relay that cannot reach the database still does a round at least once a minute. */
export const STALE_AFTER_MS = 180_000;

/** Never throws: a full disk must not stop the work, and the check notices that the file got old. */
export function createHeartbeat(dir: string): (beat: Beat) => void {
  return (beat) => {
    try {
      writeFileSync(join(dir, beat), String(process.pid));
    } catch {
      // see above
    }
  };
}

/** How long ago, or null when there was no such beat yet. */
function age(dir: string, beat: Beat, now: number): number | null {
  const file = statSync(join(dir, beat), { throwIfNoEntry: false });
  return file ? now - file.mtimeMs : null;
}

export type Health = "ready" | "not ready" | "hung";

export function readHealth(dir: string, now = Date.now()): Health {
  const alive = age(dir, "alive", now);
  if (alive === null) return "not ready"; // not even started
  if (alive > STALE_AFTER_MS) return "hung";
  const ready = age(dir, "ready", now);
  return ready !== null && ready <= STALE_AFTER_MS ? "ready" : "not ready";
}

/** The process that wrote the last beat. */
export const beatingProcess = (dir: string): number => Number(readFileSync(join(dir, "alive"), "utf8"));
