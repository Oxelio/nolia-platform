import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    exclude: [
      "**/dist/**",
      "**/node_modules/**",
      "test/caddy-ingress.test.mjs",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: ["**/*.spec.ts", "**/*.test.ts", "**/index.ts"],
    },
  },
});
