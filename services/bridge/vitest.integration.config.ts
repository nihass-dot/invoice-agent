import { defineConfig } from "vitest/config";

// Against the local Supabase stack, a local Temporal and the agent service with its fake provider. One file at a time:
// every relay takes whatever is in the one local outbox. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see README.md).
export default defineConfig({ test: { include: ["test/**/*.int.test.ts"], testTimeout: 150_000, hookTimeout: 120_000, fileParallelism: false } });
