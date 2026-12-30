import tseslint from "typescript-eslint";

export default tseslint.config(...tseslint.configs.recommended, {
  // Invoice text, file bytes and keys must never reach a log. src/main.ts prints fixed words with process.stdout.
  rules: { "no-console": "error" },
});
