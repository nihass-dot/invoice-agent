// `npm run demo:seed`: fills the local stack for docs/demo.md. Needs Node 22.18 (it strips the TypeScript types).
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { print, runCommand } from "./command.ts";
import { readStack } from "./env.ts";

const SRC = new URL("../../src/", import.meta.url);

// The app's modules import each other as "@/features/x" and "./x". Next.js and Vitest know what that means; Node does not.
registerHooks({
  resolve(specifier, context, next) {
    const base = specifier.startsWith("@/") ? new URL(specifier.slice(2), SRC) : /^\.\.?\//.test(specifier) ? new URL(specifier, context.parentURL) : null;
    if (base?.href.startsWith(SRC.href)) {
      const file = new URL(`${base.href}.ts`);
      if (existsSync(fileURLToPath(file))) return { ...next(file.href, context), format: "module-typescript" };
    }
    return next(specifier, context);
  },
});

await runCommand("demo:seed", async () => {
  const stack = await readStack(); // refuses anything that is not this computer, before anything else
  const { createSignIn } = await import("./people.ts");
  const { formatReport, seedDemo } = await import("./seed.ts");
  print(...formatReport(await seedDemo(createSignIn(stack))));
});
