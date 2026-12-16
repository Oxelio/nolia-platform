import { generateKeyPairSync, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { loadOAuthConfig, loadOAuthOptions } from "./oauth.config.js";

const issuer = "https://issuer.example.test";
const secret = () => randomBytes(32).toString("base64url");

function fixture() {
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    cookieKeys: [secret(), secret()],
    artifactKeys: [secret()],
    bindingKeys: [secret()],
    jwks: {
      keys: [
        {
          ...pair.privateKey.export({ format: "jwk" }),
          kid: "issuer-key",
          use: "sig",
          alg: "ES256",
        },
      ],
    },
  };
}

function envFor(options = fixture(), access = [secret(), secret()]) {
  return {
    DELEGATED_OAUTH_ISSUER: issuer,
    DELEGATED_OAUTH_CONFIG: JSON.stringify(options),
    DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: JSON.stringify(access),
    WEB_ORIGIN: issuer,
    TRUSTED_WEB_ADDRESS: "172.31.251.2",
  };
}

describe("delegated OAuth deployment settings", () => {
  it("supports an explicit native loopback listener and rejects a malformed address", () => {
    const database = {
      OAUTH_DATABASE_HOST: "127.0.0.1",
      OAUTH_DATABASE_PORT: "5432",
      OAUTH_DATABASE_NAME: "fixture",
      OAUTH_DATABASE_USER: "oauth",
      OAUTH_DATABASE_PASSWORD: "synthetic-password",
    };
    expect(
      loadOAuthConfig({ ...database, OAUTH_LISTEN_ADDRESS: "127.0.0.1" })
        .listenAddress,
    ).toBe("127.0.0.1");
    expect(() =>
      loadOAuthConfig({ ...database, OAUTH_LISTEN_ADDRESS: "localhost:3001" }),
    ).toThrow("Invalid OAuth listen address");
  });
  it("loads the configured HTTPS authority and independent rings with active keys first", () => {
    const options = fixture();
    const access = [secret(), secret()];
    const parsed = loadOAuthOptions(envFor(options, access));
    expect(parsed?.trustedWebAddress).toBe("172.31.251.2");
    expect(parsed?.issuer).toBe(issuer);
    expect(parsed?.cookieKeys).toEqual(options.cookieKeys);
    expect(parsed?.accessTokenKeys).toEqual(
      access.map((key) => Buffer.from(key, "base64url")),
    );
    expect(parsed?.artifactKeys).toEqual(
      options.artifactKeys.map((key) => Buffer.from(key, "base64url")),
    );
    expect(loadOAuthOptions({})).toBeUndefined();
  });

  it("rejects malformed or unsafe configuration with a secret-free error", () => {
    const options = fixture();
    const keys = options.jwks.keys.map(
      ({ d: _privateKey, ...publicKey }) => publicKey,
    );
    const weakConfigurations: NodeJS.ProcessEnv[] = [
      { ...envFor(options), DELEGATED_OAUTH_CONFIG: "{" },
      {
        ...envFor(options),
        DELEGATED_OAUTH_ISSUER: "http://issuer.example.test",
      },
      { ...envFor(options), DELEGATED_OAUTH_ISSUER: `${issuer}/path` },
      { ...envFor(options), DELEGATED_OAUTH_ISSUER: undefined },
      { ...envFor(options), WEB_ORIGIN: "https://other.example.test" },
      { ...envFor(options), TRUSTED_WEB_ADDRESS: undefined },
      { ...envFor(options), TRUSTED_WEB_ADDRESS: "web" },
      { ...envFor(options), DELEGATED_OAUTH_CONFIG: undefined },
      { ...envFor(options), DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: undefined },
      envFor({ ...options, artifactKeys: options.cookieKeys }),
      envFor(options, [...options.bindingKeys]),
      envFor({ ...options, artifactKeys: ["short-key"] }),
      envFor({ ...options, jwks: { keys: [] } }),
      {
        ...envFor(options),
        DELEGATED_OAUTH_CONFIG: JSON.stringify({ ...options, issuer }),
      },
      {
        ...envFor(options),
        DELEGATED_OAUTH_CONFIG: JSON.stringify({ ...options, jwks: { keys } }),
      },
    ];
    for (const env of weakConfigurations) {
      expect(() => loadOAuthOptions(env)).toThrow(
        /^Invalid delegated OAuth configuration$/u,
      );
    }
  });

  it("keeps disabled OAuth empty and resolves only the configured canonical MCP resource", () => {
    const databaseSettings = {
      OAUTH_DATABASE_HOST: "postgres",
      OAUTH_DATABASE_PORT: "5432",
      OAUTH_DATABASE_NAME: "disposable",
      OAUTH_DATABASE_USER: "oauth",
      OAUTH_DATABASE_PASSWORD: "synthetic-password",
    };
    const redisSettings = {
      OAUTH_REDIS_HOST: "redis",
      OAUTH_REDIS_PORT: "6379",
    };
    expect(loadOAuthConfig(databaseSettings)).toMatchObject({
      port: 3001,
      issuer: undefined,
      resources: [],
    });
    const enabled = {
      ...databaseSettings,
      ...redisSettings,
      ...envFor(),
      MCP_CONFIG: JSON.stringify({
        enabled: true,
        resource: `${issuer}/mcp`,
      }),
    };
    expect(loadOAuthConfig(enabled).resources).toMatchObject([
      { id: "mcp", uri: `${issuer}/mcp` },
    ]);
    expect(() =>
      loadOAuthConfig({
        ...enabled,
        DELEGATED_OAUTH_ISSUER: "https://other.example.test",
      }),
    ).toThrow("Invalid delegated OAuth configuration");
    expect(() =>
      loadOAuthConfig({ ...enabled, OAUTH_REDIS_PORT: undefined }),
    ).toThrow("Invalid OAuth session store configuration");
  });
});
