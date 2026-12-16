import base from "@architecture/eslint-config";
import architecture from "@architecture/eslint-config/architecture";
import node from "@architecture/eslint-config/node";

const privilegedImports = {
  group: [
    "@architecture/iam*",
    "@architecture/*-persistence-*",
    "@architecture/postgres-runtime",
    "@architecture/messaging*",
    "kysely",
    "pg",
    "oidc-provider",
    "ioredis",
    "nodemailer",
  ],
  message:
    "The isolated MCP host cannot import business or privileged adapters.",
};

export default [
  ...base,
  ...node,
  ...architecture,
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [privilegedImports] }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/adapters/protocol/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            privilegedImports,
            {
              group: ["@modelcontextprotocol/*"],
              message:
                "The pinned SDK belongs to the private protocol adapter.",
            },
          ],
        },
      ],
    },
  },
];
