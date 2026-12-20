import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint, Linter } from "eslint";
import { describe, expect, it } from "vitest";

import { createPrivateRoutingBoundary } from "./private-routing-boundary.ts";

const root = new URL("../../../", import.meta.url),
  app = "apps/ai-workspace-web",
  domain = "packages/contexts/agent-routing";
describe("private-client boundary in the actual workspaces", () => {
  it.each([
    [app, "src/probe.ts", "@nolia/agent-routing", true],
    [app, "src/probe.ts", "./private-page.js", true],
    [app, "src/probe.ts", "@nolia/agent-routing/domain", false],
    [
      app,
      "src/probe.ts",
      "../../../packages/contexts/agent-routing/src/domain/routing.types.js",
      false,
    ],
    [app, "src/probe.ts", "@architecture/iam/application", false],
    [app, "src/probe.ts", "../../web/src/App", false],
    [domain, "src/application/probe.ts", "../domain/routing.types.js", true],
    [domain, "src/domain/probe.ts", "./routing.types.js", true],
    [
      domain,
      "src/domain/probe.ts",
      "../application/assess-routing.use-case.js",
      false,
    ],
    [
      domain,
      "src/application/probe.ts",
      "@architecture/messaging/application",
      false,
    ],
    [
      domain,
      "src/application/probe.ts",
      "../../../../../apps/web/src/App.tsx",
      false,
    ],
    [domain, "src/domain/probe.ts", "node:fs", false],
    ["apps/web", "src/probe.ts", "@nolia/agent-routing", false],
    [
      "apps/api",
      "src/probe.ts",
      "../../ai-workspace-web/src/private-page.js",
      false,
    ],
    [
      "packages/contexts/iam",
      "src/domain/probe.ts",
      "../../../agent-routing/src/domain/routing.types.js",
      false,
    ],
  ] as const)(
    "%s/%s → %s allowed=%s",
    async (workspace, filePath, spec, allowed) => {
      const engine = new ESLint({
        cwd: fileURLToPath(new URL(workspace + "/", root)),
      });
      const [result] = await engine.lintText(
        'export { probe } from "' + spec + '";',
        { filePath },
      );
      expect(
        result?.messages.some(
          (m) => m.ruleId === "nolia/private-routing" && m.severity === 2,
        ),
      ).toBe(!allowed);
    },
  );
  it.each([
    'export type T = import("@nolia/agent-routing").Profile;',
    'import T = require("@nolia/agent-routing");',
    'void import("@nolia/agent-routing");',
  ])("rejects alternate Core import syntax: %s", async (code) => {
    const engine = new ESLint({
      cwd: fileURLToPath(new URL("apps/web/", root)),
    });
    const [result] = await engine.lintText(code, { filePath: "src/probe.ts" });
    expect(
      result?.messages.some(
        (m) => m.ruleId === "nolia/private-routing" && m.severity === 2,
      ),
    ).toBe(true);
  });
  it("exports exactly one routing entry and gives the domain no browser or Node ambient types", () => {
    const json = (p: string) =>
      JSON.parse(readFileSync(new URL(domain + "/" + p, root), "utf8"));
    expect(Object.keys(json("package.json").exports)).toEqual(["."]);
    expect(json("package.json").exports["."].default).toBe(
      "./dist/application/assess-routing.use-case.js",
    );
    expect(json("tsconfig.json").compilerOptions.lib).toEqual(["es2023"]);
    expect(json("tsconfig.json").compilerOptions.types).toEqual([]);
  });
});

describe("statically identifiable alternatives in the effective rule", () => {
  it.each([
    ["apps/web", "src/probe.ts", "void import(`@nolia/agent-routing`);", false],
    [
      "apps/web",
      "src/probe.ts",
      'const name="agent-routing"; void import(`@nolia/${name}`);',
      false,
    ],
    [
      "apps/web",
      "src/probe.ts",
      'const x="@nolia/"+"ai-workspace-web"; void require(x);',
      false,
    ],
    ["apps/web", "src/probe.ts", 'const x="./App"; void import(x);', true],
    ["apps/web", "src/probe.ts", "void import(runtimePath);", true],
    [
      "apps/web",
      "src/probe.ts",
      'const x="@nolia/agent-routing" as const; void import(x);',
      false,
    ],
    [
      app,
      "src/probe.ts",
      'void import("@nolia/agent-routing" satisfies string);',
      true,
    ],
    [
      app,
      "src/probe.ts",
      'const x="@nolia/"+"agent-routing"; void import(x);',
      true,
    ],
    [
      app,
      "src/probe.ts",
      'const x="@architecture/"+"iam"; void import(x);',
      false,
    ],
    [app, "src/probe.ts", "void import(runtimePath);", false],
    [
      domain,
      "src/application/probe.ts",
      "void import(`../domain/routing.types.js`);",
      true,
    ],
    [
      domain,
      "src/domain/probe.ts",
      'void import("../application/"+"assess-routing.use-case.js");',
      false,
    ],
  ] as const)(
    "%s/%s: %s allowed=%s",
    async (workspace, filePath, code, allowed) => {
      const engine = new ESLint({
        cwd: fileURLToPath(new URL(workspace + "/", root)),
      });
      const [result] = await engine.lintText(code, { filePath });
      expect(result?.fatalErrorCount).toBe(0);
      expect(
        result?.messages.some(
          (m) => m.ruleId === "nolia/private-routing" && m.severity === 2,
        ),
      ).toBe(!allowed);
    },
  );
  it("uses only repo-relative workspace segments when the checkout sits under src", () => {
    // The parent deliberately resembles a real private workspace AND contains /src/.
    const cwd = fileURLToPath(
      new URL("apps/ai-workspace-web/src/nested-checkout/", root),
    );
    const rule = createPrivateRoutingBoundary(cwd),
      linter = new Linter({ cwd });
    const inspect = (filename: string, code: string) =>
      linter
        .verify(
          code,
          [
            {
              files: ["**/*.js"],
              plugins: { nolia: { rules: { boundary: rule } } },
              rules: { "nolia/boundary": "error" },
            },
          ],
          { filename: resolve(cwd, filename) },
        )
        .map((m) => m.ruleId);
    expect(
      inspect("apps/web/build-config.js", 'import "@nolia/agent-routing";'),
    ).toEqual([]);
    expect(
      inspect("apps/web/src/file.js", 'import "@nolia/agent-routing";'),
    ).toEqual(["nolia/boundary"]);
    expect(
      inspect(
        "apps/ai-workspace-web/src/file.js",
        'import "@nolia/agent-routing";',
      ),
    ).toEqual([]);
    expect(
      inspect(
        "apps/ai-workspace-web/src/file.js",
        'import "../../web/src/App.js";',
      ),
    ).toEqual(["nolia/boundary"]);
  });
});
