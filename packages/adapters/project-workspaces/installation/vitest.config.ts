import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.ts", "**/scripts/private-projects/*.mjs"],
      allowExternal: true,
      exclude: ["**/*.spec.ts", "**/*.test.ts", "**/index.ts"],
    },
    exclude: ["**/dist/**", "**/node_modules/**"],
  },
});
