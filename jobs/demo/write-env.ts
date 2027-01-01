// `npm run demo:env`: writes `.env.local` for the local stack, once. An existing file is never changed.
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { print, runCommand } from "./command.ts";
import { appSettings, readStack } from "./env.ts";

const FILE = fileURLToPath(new URL("../../.env.local", import.meta.url));

await runCommand("demo:env", async () => {
  const settings = appSettings(await readStack());
  try {
    await writeFile(FILE, settings, { flag: "wx" });
    print("Wrote .env.local for the local stack.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    print(".env.local is already there. It was not changed.");
  }
});
