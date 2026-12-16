import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const sourcePath = (path: string) =>
  fileURLToPath(new URL(path, import.meta.url)).replaceAll("\\", "/");
const iamPersistenceSource = sourcePath(
  "../../adapters/iam/persistence-kysely/src",
);

export default defineConfig({
  resolve: {
    alias: {
      "@architecture/iam-persistence-kysely/oauth-credentials": `${iamPersistenceSource}/oauth/index.ts`,
      "@architecture/iam-persistence-kysely": `${iamPersistenceSource}/index.ts`,
    },
  },
  test: {
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportsDirectory: "./coverage",
      allowExternal: true,
      include: [
        `${sourcePath("./src")}/**/*.ts`,
        `${iamPersistenceSource}/oauth/kysely-access-token.store.ts`,
        `${iamPersistenceSource}/persistence/migrations/015_isolate_iam_oauth_access_tokens.ts`,
      ],
      exclude: ["**/*.spec.ts", "**/*.test.ts", "**/index.ts"],
    },
    exclude: ["**/dist/**", "**/node_modules/**"],
  },
});
