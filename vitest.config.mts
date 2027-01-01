import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "jobs/**/*.test.ts", "deploy/**/*.test.ts"],
    exclude: ["node_modules", "e2e", ".next", "**/*.int.test.ts"],
  },
});
