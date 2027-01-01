import { defineConfig, devices } from "@playwright/test";

// The full smoke test (smoke.ts --full) against the containers that `node deploy/local.ts up` started. It starts nothing.
export default defineConfig({
  testDir: ".",
  testMatch: "full-path.spec.ts",
  reporter: "list",
  timeout: 180_000,
  use: { baseURL: process.env.SMOKE_URL ?? "http://localhost:3000" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
