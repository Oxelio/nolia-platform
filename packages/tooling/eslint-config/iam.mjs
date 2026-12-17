import { iamDomainAdvisory } from "./advisory.mjs";
import { foreignContextImports } from "./context.mjs";

const technical = [
  "kysely",
  "kysely/*",
  "pg",
  "ioredis",
  "fastify",
  "react",
  "zod",
  "qrcode",
  "argon2",
  "bcrypt",
  "nodemailer",
  "postmark",
  "node:*",
  "@architecture/*-kysely",
  "@architecture/*-redis",
  "@architecture/*-argon2",
  "@architecture/*-bcrypt",
  "@architecture/*-nodemailer",
  "@architecture/*-postmark",
  "@architecture/*-webhook",
  "@architecture/iam-email-verification-sha256",
  "**/contexts/**/src/**",
];
const restricted = (patterns) => [
  "error",
  {
    patterns: [
      {
        group: patterns.map((pattern) =>
          pattern.startsWith("#") ? `\\${pattern}` : pattern,
        ),
        message:
          "Respect IAM's inward dependency direction and public application contracts.",
      },
    ],
  },
];
export default [
  {
    files: ["src/domain/**/*.ts"],
    ignores: ["**/*.spec.ts"],
    rules: {
      "no-restricted-imports": restricted([
        ...technical,
        ...foreignContextImports("iam"),
        "#accounts/**",
        "#authentication/**",
        "#access-administration/**",
        "#repositories/**",
        "#ports/**",
        "#events/**",
        "#test/**",
        "#transactions/**",
        "#testing/**",
        "#application-result",
        "**/application/**",
        "@architecture/iam/application",
        "@architecture/iam/src/**",
      ]),
    },
  },
  {
    files: ["src/application/**/*.ts"],
    ignores: ["**/*.spec.ts"],
    rules: {
      "no-restricted-imports": restricted([
        ...technical,
        ...foreignContextImports("iam", "messaging"),
        "@architecture/*/src/**",
        "**/adapters/**",
        "**/apps/**",
      ]),
    },
  },
  ...iamDomainAdvisory,
];
