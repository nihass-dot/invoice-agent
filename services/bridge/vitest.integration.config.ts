import { defineConfig } from "vitest/config";

// Against the local Supabase stack. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see README.md).
export default defineConfig({ test: { include: ["test/**/*.int.test.ts"], testTimeout: 30_000, hookTimeout: 60_000 } });
