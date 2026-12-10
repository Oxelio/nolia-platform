import "#config/app.config";

import { generateKeyPairSync, randomBytes } from "node:crypto";

export const issuer = "https://127.0.0.1:5443";
export const clientOrigin = "https://localhost:5444";

export function fixtureEnvironment() {
  const key = () => randomBytes(32).toString("base64url");
  const apiPassword = key();
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    DATABASE_HOST: "127.0.0.1",
    DATABASE_PORT: "55433",
    DATABASE_NAME: "iam_manual_oauth",
    DATABASE_USER: "iam_manual_api",
    DATABASE_PASSWORD: apiPassword,
    PREPARATION_DATABASE_USER: "iam_manual",
    PREPARATION_DATABASE_PASSWORD: "iam_manual",
    API_DATABASE_USER: "iam_manual_api",
    API_DATABASE_PASSWORD: apiPassword,
    WORKER_DATABASE_USER: "iam_manual_worker",
    WORKER_DATABASE_PASSWORD: key(),
    OAUTH_DATABASE_USER: "iam_manual_oauth",
    OAUTH_DATABASE_PASSWORD: key(),
    MCP_GATEWAY_DATABASE_USER: "iam_manual_mcp_gateway",
    MCP_GATEWAY_DATABASE_PASSWORD: key(),
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: "56380",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: "51025",
    SMTP_USERNAME: "manual",
    SMTP_PASSWORD: "manual",
    SMTP_FROM_ADDRESS: "validation@example.test",
    SMTP_VERIFY_URL: issuer + "/verify",
    SMTP_RECOVERY_URL: issuer + "/recovery",
    SMTP_DELETION_CANCELLATION_URL: issuer + "/cancel-deletion",
    SECURITY_ENCRYPTION_KEY: "disposable-manual-fixture-key-never-reuse",
    WEB_ORIGIN: issuer,
    COOKIE_SECURE: "true",
    TRUST_PROXY: "false",
    DELEGATED_OAUTH_ISSUER: issuer,
    DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: JSON.stringify([key()]),
    DELEGATED_OAUTH_CONFIG: JSON.stringify({
      cookieKeys: [key()],
      artifactKeys: [key()],
      bindingKeys: [key()],
      jwks: {
        keys: [
          {
            ...privateKey.export({ format: "jwk" }),
            kid: "manual",
            alg: "ES256",
            use: "sig",
          },
        ],
      },
    }),
  };
}

export function configureFixture() {
  const {
    DELEGATED_OAUTH_CONFIG,
    DELEGATED_OAUTH_ACCESS_TOKEN_KEYS,
    ...shared
  } = fixtureEnvironment();
  Object.assign(process.env, shared);
  return {
    ...shared,
    DELEGATED_OAUTH_CONFIG,
    DELEGATED_OAUTH_ACCESS_TOKEN_KEYS,
  };
}
