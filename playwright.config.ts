import { defineConfig, devices } from "@playwright/test";
import { AGENT_TEST_TOKEN } from "./e2e/helpers/agent";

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
  projects: [
    // Nothing carries work to the workflow engine here, so an invoice stays where a test puts it.
    { name: "chromium", testIgnore: "workflow.spec.ts", use: { ...devices["Desktop Chrome"] } },
    // The whole path with a real engine and bridge (spec 004 T10). Last and in one worker: the bridge takes any waiting work.
    { name: "workflow", testMatch: "workflow.spec.ts", dependencies: ["chromium"], fullyParallel: false, use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: [
    {
      // The real agent service with the fake provider, for the bridge that `workflow.spec.ts` starts: no model and no key.
      // The token is a throwaway for this test run, not a secret. Uses the service's own virtualenv when there is one, else
      // `python3` (CI installs the packages).
      command:
        'sh -c \'if [ -x .venv/bin/python ]; then PY=.venv/bin/python; else PY=python3; fi; exec "$PY" -m uvicorn --factory agent_service.main:create_app --host 127.0.0.1 --port 8787\'',
      cwd: "./services/agents",
      env: { AGENT_SERVICE_TOKEN: AGENT_TEST_TOKEN, EXTRACTION_PROVIDER: "fake", EXTRACTION_FAKE_MARKERS: "1", AGENT_MAX_PER_MINUTE: "600" },
      url: "http://127.0.0.1:8787/healthz",
      // Never reuse: /healthz is open, so a stray agent with another token or provider would look healthy and fail
      // every extraction test with a confusing cause. A busy port fails loudly instead.
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Test the production build: it is what ships, and dev mode compiles every route on its first
      // request, which made cold runs flaky. Locally, a server already running on :3000 (for example
      // `npm run dev`) is reused, so you can still iterate against dev mode.
      command: "npm run build && npm run start",
      url: "http://localhost:3000",
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
  ],
});
