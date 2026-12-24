import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Integration tests talk to the local Supabase stack (`npm run db:start`) using the env vars in
// `.env.local`. They are separate from `npm test` so the plain unit run needs no Docker.
export default defineConfig(({ mode }) => ({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["src/**/*.int.test.ts", "jobs/**/*.int.test.ts"],
    env: loadEnv(mode, process.cwd(), ""),
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // One file at a time: tests create real users and send real (local) emails.
    fileParallelism: false,
  },
}));
