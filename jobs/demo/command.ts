// What the two demo commands share: printing, and how an error is told.
import { DemoProblem } from "./env.ts";

export const print = (...lines: string[]) => process.stdout.write(`${lines.join("\n")}\n`);

/** Runs a command. Only our own words are printed: another error may hold a key or an address. */
export async function runCommand(name: string, command: () => Promise<void>): Promise<void> {
  try {
    await command();
  } catch (error) {
    print(`${name}: ${error instanceof DemoProblem ? error.message : "Something went wrong. Is the local stack running (npm run db:start)?"}`);
    process.exitCode = 1;
  }
}
