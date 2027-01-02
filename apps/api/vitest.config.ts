import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@nolia/agent-profiles-persistence-kysely": fileURLToPath(
        new URL(
          "../../packages/adapters/agent-profiles/persistence-kysely/src/index.ts",
          import.meta.url,
        ),
      ),
      "@nolia/agent-profiles": fileURLToPath(
        new URL(
          "../../packages/contexts/agent-profiles/src/index.ts",
          import.meta.url,
        ),
      ),
      "@architecture/audit-persistence-kysely": fileURLToPath(
        new URL(
          "../../packages/adapters/audit/persistence-kysely/src/index.ts",
          import.meta.url,
        ),
      ),
      "@architecture/iam-persistence-kysely/oauth-credentials": fileURLToPath(
        new URL(
          "../../packages/adapters/iam/persistence-kysely/src/oauth/index.ts",
          import.meta.url,
        ),
      ),
      "@architecture/iam-persistence-kysely": fileURLToPath(
        new URL(
          "../../packages/adapters/iam/persistence-kysely/src/index.ts",
          import.meta.url,
        ),
      ),
      "@architecture/notifications-persistence-kysely": fileURLToPath(
        new URL(
          "../../packages/adapters/notifications/persistence-kysely/src/index.ts",
          import.meta.url,
        ),
      ),
    },
  },
  test: {
    environment: "node",
    exclude: ["**/dist/**", "**/node_modules/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportsDirectory: "./coverage",
      allowExternal: true,
      include: [
        "src/**/*.ts",
        "../../packages/adapters/agent-profiles/persistence-kysely/src/**/*.ts",
        "../../packages/contexts/agent-profiles/src/**/*.ts",
        "test/manual-oauth/**/*.ts",
        // The real qualification imports these executable fixture modules in this workspace.
        "test/private-projects-b.mjs",
        "test/private-projects-browser-b.mjs",
        "test/private-projects-restore-b.mjs",
        "../../packages/adapters/audit/persistence-kysely/src/**/*.ts",
        "../../packages/adapters/iam/persistence-kysely/src/**/*.ts",
        "../../packages/adapters/notifications/persistence-kysely/src/**/*.ts",
      ],
      exclude: [
        "**/*.spec.ts",
        "**/*.spec.tsx",
        "**/*.test.ts",
        "**/index.ts",
        "../../packages/adapters/**/persistence-kysely/src/schema.ts",
        "../../packages/adapters/iam/persistence-kysely/src/persistence/schema.ts",
      ],
    },
  },
});
