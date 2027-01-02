import { defineConfig, devices } from "@playwright/test";

// Tests against the containers that `node deploy/local.ts up` started. This file starts nothing.
//   smoke       what `smoke.ts --full` runs
//   scenarios   stops and starts the stack: networks, a release, lost data
export default defineConfig({
  testDir: ".",
  // One after the other: a scenario takes the stack away from everybody.
  workers: 1,
  // On CI also as annotations, so that a failure is readable without the log.
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  timeout: 180_000,
  expect: { timeout: 15_000 },
  use: { ...devices["Desktop Chrome"], baseURL: process.env.SMOKE_URL ?? "http://localhost:3000" },
  projects: [
    { name: "smoke", testMatch: "full-path.spec.ts" },
    { name: "scenarios", testMatch: "scenarios.spec.ts" },
  ],
});
