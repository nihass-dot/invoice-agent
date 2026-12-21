import { defineConfig, devices } from "@playwright/test";

// End-to-end tests run against a locally started app and local Supabase.
// Browsers are installed separately: `npx playwright install chromium`.
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // On CI also emit GitHub annotations so failures are readable without downloading logs.
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  // CI runners are slower than a laptop and compile pages on first request in dev mode.
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
