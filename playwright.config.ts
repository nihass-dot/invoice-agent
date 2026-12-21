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
  // Allow for slower machines (CI runners).
  expect: { timeout: process.env.CI ? 15_000 : 10_000 },
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Test the production build: it is what ships, and dev mode compiles every route on its first
    // request, which made cold runs flaky. Locally, a server already running on :3000 (for example
    // `npm run dev`) is reused, so you can still iterate against dev mode.
    command: "npm run build && npm run start",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
  },
});
