import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

async function boundaries(workspace, filePath, code) {
  const cwd = fileURLToPath(
    new URL("../../../" + workspace + "/", import.meta.url),
  );
  const [result] = await new ESLint({ cwd }).lintText(code, { filePath });
  expect(result.messages.filter((m) => m.fatal)).toEqual([]);
  return result.messages
    .filter((m) =>
      ["no-restricted-syntax", "no-restricted-imports"].includes(m.ruleId),
    )
    .map((m) => [m.ruleId, m.severity]);
}
const syntax = ["no-restricted-syntax", 1],
  parent = ["no-restricted-imports", 1],
  hard = ["no-restricted-imports", 2];
describe("effective additive architecture checks", () => {
  it.each([
    [
      "packages/contexts/iam",
      "src/domain/one.ts",
      'export type Used = import("#accounts/a").Used;',
      syntax,
    ],
    [
      "packages/contexts/iam",
      "src/domain/one.ts",
      'export const f = () => import("../application/a.js");',
      syntax,
    ],
    [
      "packages/contexts/iam",
      "src/domain/sub/one.ts",
      'export const f = () => import("#ports/a");',
      syntax,
    ],
    [
      "packages/contexts/iam",
      "src/domain/sub/one.ts",
      'export const f = () => import("../application/local.js");',
      null,
    ],
    [
      "packages/contexts/iam",
      "src/domain/sub/one.ts",
      'export type Used = import("#entities/account").Used;',
      null,
    ],
    [
      "packages/contexts/iam",
      "src/domain/one.ts",
      'export type { Account } from "#accounts/a";',
      hard,
    ],
    [
      "packages/contexts/iam",
      "src/application/one.ts",
      'export type { Message } from "@architecture/messaging/application";',
      null,
    ],
    [
      "apps/web",
      "src/probe.tsx",
      'export const f = () => import("@architecture/iam/domain");',
      syntax,
    ],
    [
      "apps/web",
      "src/probe.ts",
      'export type { Port } from "@architecture/notifications/application";',
      syntax,
    ],
    [
      "apps/web",
      "src/probe.ts",
      'export { query } from "#services/http";',
      null,
    ],
    [
      "packages/shared/foundation",
      "src/probe.ts",
      'export type Used = import("@architecture/iam-persistence-kysely").Used;',
      syntax,
    ],
    [
      "packages/shared/foundation",
      "src/probe.ts",
      'export { v4 } from "uuid";',
      null,
    ],
    [
      "packages/adapters/iam/audit-bridge",
      "src/probe.ts",
      'export type Used = import("@architecture/iam/src/model").Used;',
      syntax,
    ],
    [
      "packages/adapters/iam/audit-bridge",
      "src/probe.ts",
      'export { secret } from "@architecture/iam/src/model";',
      hard,
    ],
    [
      "apps/api",
      "src/composition-root/probe.ts",
      'export type { Repo } from "@architecture/iam-persistence-kysely";',
      null,
    ],
  ])("%s %s: %s", async (workspace, file, code, expected) => {
    expect(await boundaries(workspace, file, code)).toEqual(
      expected ? [expected] : [],
    );
  });
  it.each([
    "email-nodemailer",
    "email-postmark",
    "password-argon2",
    "password-bcrypt",
    "persistence-kysely",
    "session-redis",
  ])(
    "adds a warning without replacing the parent-import warning in %s",
    async (name) => {
      const workspace = "packages/adapters/iam/" + name,
        file = "src/nested/probe.ts";
      expect(
        await boundaries(
          workspace,
          file,
          'export type { X } from "@architecture/iam/src/domain/user";',
        ),
      ).toEqual([syntax]);
      expect(
        await boundaries(workspace, file, 'export type { X } from "../model";'),
      ).toEqual([parent]);
      expect(
        await boundaries(
          workspace,
          file,
          'export type { X } from "@architecture/iam/application";',
        ),
      ).toEqual([]);
    },
  );
});
