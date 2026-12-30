import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Copied components (src/vendor/README.md): kept close to their source, still type-checked.
    "src/vendor/**",
    // Its own package, with its own lint (services/bridge/README.md).
    "services/**",
  ]),
]);

export default eslintConfig;
