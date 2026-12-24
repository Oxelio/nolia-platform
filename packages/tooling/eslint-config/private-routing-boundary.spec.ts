import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint, Linter } from "eslint";
import { expect, it } from "vitest";

import { createPrivateRoutingBoundary } from "./private-routing-boundary.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const web = "apps/web",
  pkg = "packages/contexts/agent-routing",
  adapter = "src/features/agent-routing/routing-adapter.ts";
const rootImport = 'import {assessRouting} from "@nolia/agent-routing";';
const cases: [string, string, string, boolean][] = [
  [
    web,
    "src/features/agent-routing/managed-interpreter.ts",
    'import {providerBody} from "@nolia/managed-analysis";',
    true,
  ],
  [web, adapter, 'import "@nolia/managed-analysis";', false],
  [
    web,
    "src/features/agent-routing/managed-interpreter.ts",
    'import "@nolia/managed-analysis/internal";',
    false,
  ],
  [pkg, "src/domain/probe.ts", 'import "@nolia/managed-analysis";', false],
  [
    "apps/api",
    "src/features/managed-analysis/ollama.ts",
    'import {providerBody} from "@nolia/managed-analysis";',
    true,
  ],
  [
    "apps/api",
    "src/features/iam/other.ts",
    'import "@nolia/managed-analysis";',
    false,
  ],
  [web, adapter, rootImport, true],
  [web, adapter, 'import type {Catalogue} from "@nolia/agent-routing";', true],
  [
    web,
    adapter,
    'import {type Answers, assessRouting as evaluate} from "@nolia/agent-routing";',
    true,
  ],
  [
    web,
    adapter,
    'export {assessRouting as evaluate} from "@nolia/agent-routing";',
    false,
  ],
  [web, adapter, 'import * as privateApi from "@nolia/agent-routing";', false],
  [web, adapter, 'import {other} from "@nolia/agent-routing";', false],
  [
    web,
    adapter,
    'import type {Profile} from "@nolia/agent-routing/src/domain/routing.types";',
    false,
  ],
  [web, adapter, 'void import("@nolia/agent-routing");', false],
  [web, "src/pages/probe.ts", rootImport, false],
  [
    web,
    "src/pages/probe.ts",
    'export type T=import("@nolia/agent-routing").Profile;',
    false,
  ],
  [
    web,
    "src/pages/probe.ts",
    'import R = require("@nolia/agent-routing");',
    false,
  ],
  [
    web,
    "src/pages/probe.ts",
    'const name="agent-routing"; void import(`@nolia/${name}`);',
    false,
  ],
  [
    web,
    "src/pages/probe.ts",
    'const v="@nolia/"+"agent-routing" as const; void require(v);',
    false,
  ],
  [
    web,
    "src/pages/probe.ts",
    'export * from "../../../../packages/contexts/agent-routing/dist/index.js";',
    false,
  ],
  [
    web,
    "src/pages/probe.ts",
    'export {assessTask} from "#app/features/agent-routing/routing-adapter";',
    false,
  ],
  [
    web,
    "src/features/agent-routing/feature.ts",
    'import type {Advice} from "./routing-adapter";',
    true,
  ],
  [
    web,
    "src/features/agent-routing/feature.ts",
    'import "../../services/api";',
    false,
  ],
  [
    web,
    "src/features/agent-routing/feature.ts",
    'import "@architecture/iam/application";',
    false,
  ],
  [web, "src/features/agent-routing/feature.ts", "void import(target);", false],
  [
    "apps/api",
    "src/probe.ts",
    'const x="@nolia/agent-routing" satisfies string; void import(x);',
    false,
  ],
  [
    "apps/api",
    "src/probe.ts",
    'export * from "../../web/src/features/agent-routing/routing-adapter.ts";',
    false,
  ],
  [
    pkg,
    "src/application/probe.ts",
    'import "../domain/routing.types.js";',
    true,
  ],
  [
    pkg,
    "src/domain/probe.ts",
    'void import("../application/"+"assess-routing.use-case.js");',
    false,
  ],
  [pkg, "src/domain/probe.ts", 'import "react";', false],
  [pkg, "src/domain/probe.ts", 'import "node:fs";', false],
  [pkg, "src/application/probe.ts", 'import "@architecture/iam";', false],
  [
    pkg,
    "src/application/probe.ts",
    'import "../../../../../apps/web/src/features/agent-routing/routing-adapter.ts";',
    false,
  ],
  [
    pkg,
    "src/application/probe.ts",
    'import "@architecture/messaging/application";',
    false,
  ],
  [web, "vite.config.ts", 'import {defineConfig} from "vite";', true],
];
it.each(cases)(
  "%s/%s: %s allowed=%s",
  async (workspace, filePath, code, allowed) => {
    const engine = new ESLint({ cwd: resolve(root, workspace) });
    const [result] = await engine.lintText(code, { filePath });
    expect(result?.fatalErrorCount).toBe(0);
    expect(
      result?.messages.filter(
        (m) => m.ruleId === "nolia/private-routing" && m.severity === 2,
      ).length === 0,
    ).toBe(allowed);
  },
);
it("matches only repository-relative source in a nested src checkout", () => {
  const cwd = resolve(root, "apps/web/src/nested");
  const linter = new Linter({ cwd }),
    rule = createPrivateRoutingBoundary(cwd);
  const messages = (path: string, code: string) =>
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
        { filename: resolve(cwd, path) },
      )
      .map((m) => m.ruleId);
  expect(messages("apps/web/vite.config.js", 'import "vite";')).toEqual([]);
  expect(messages("apps/web/src/page.js", rootImport)).toEqual([
    "nolia/boundary",
  ]);
  expect(
    messages(
      "packages/contexts/agent-routing/src/domain/file.js",
      'import "react";',
    ),
  ).toEqual(["nolia/boundary"]);
});
