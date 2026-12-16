import { isIP } from "node:net";

import type { ProtectedResource } from "@architecture/iam/domain";
import {
  parseAccessTokenKeys,
  parseOAuthIssuer,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import {
  createMcpResource,
  mcpPath,
  parseMcpConfig,
} from "@architecture/mcp-resource";
import type { Configuration } from "oidc-provider";
import { z } from "zod";

export interface OAuthOptions {
  issuer: string;
  accessTokenKeys: [Buffer, ...Buffer[]];
  cookieKeys: [string, ...string[]];
  artifactKeys: [Buffer, ...Buffer[]];
  bindingKeys: [Buffer, ...Buffer[]];
  jwks: NonNullable<Configuration["jwks"]>;
  trustedWebAddress?: string;
}

const key = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/u)
  .refine(
    (value) => Buffer.from(value, "base64url").toString("base64url") === value,
  );
const ring = z
  .tuple([key])
  .rest(key)
  .refine((keys) => keys.length <= 2);
const privateSettings = z.strictObject({
  cookieKeys: ring,
  artifactKeys: ring,
  bindingKeys: ring,
  jwks: z.object({
    keys: z
      .array(
        z.strictObject({
          kty: z.literal("EC"),
          crv: z.literal("P-256"),
          kid: z.string().min(1),
          alg: z.literal("ES256"),
          use: z.literal("sig"),
          x: key,
          y: key,
          d: key,
        }),
      )
      .min(1)
      .max(2),
  }),
});

export function loadOAuthOptions(
  env: NodeJS.ProcessEnv,
): OAuthOptions | undefined {
  const rawPrivateSettings = env["DELEGATED_OAUTH_CONFIG"];
  const rawIssuer = env["DELEGATED_OAUTH_ISSUER"];
  const rawAccessTokenKeys = env["DELEGATED_OAUTH_ACCESS_TOKEN_KEYS"];
  if (
    [rawPrivateSettings, rawIssuer, rawAccessTokenKeys].every(
      (value) => value === undefined,
    )
  ) {
    return;
  }
  try {
    const issuer = parseOAuthIssuer(rawIssuer);
    const trustedWebAddress = env["TRUSTED_WEB_ADDRESS"];
    if (
      !issuer ||
      issuer !== env["WEB_ORIGIN"] ||
      rawPrivateSettings === undefined ||
      !trustedWebAddress ||
      isIP(trustedWebAddress) !== 4
    ) {
      throw new Error("Incomplete delegated OAuth configuration");
    }
    const accessTokenKeys = parseAccessTokenKeys(rawAccessTokenKeys);
    const { cookieKeys, artifactKeys, bindingKeys, jwks } =
      privateSettings.parse(JSON.parse(rawPrivateSettings));
    const keys = [
      ...cookieKeys,
      ...artifactKeys,
      ...bindingKeys,
      ...accessTokenKeys.map((key) => key.toString("base64url")),
    ];
    if (new Set(keys).size !== keys.length) {
      throw new Error("OAuth key rings must be independent");
    }
    const decode = ([active, ...previous]: [string, ...string[]]): [
      Buffer,
      ...Buffer[],
    ] => [
      Buffer.from(active, "base64url"),
      ...previous.map((key) => Buffer.from(key, "base64url")),
    ];
    return {
      issuer,
      trustedWebAddress,
      accessTokenKeys,
      cookieKeys,
      artifactKeys: decode(artifactKeys),
      bindingKeys: decode(bindingKeys),
      jwks,
    };
  } catch {
    throw new Error("Invalid delegated OAuth configuration");
  }
}

const port = z.coerce.number().int().min(1).max(65_535);
const required = z.string().min(1);
const database = z.object({
  host: required,
  port,
  database: required,
  user: required,
  password: required,
});
const redis = z.object({ host: required, port });

export interface OAuthRuntimeConfig {
  readonly listenAddress?: string;
  readonly database: z.infer<typeof database>;
  readonly port: number;
  readonly issuer:
    | { readonly options: OAuthOptions; readonly redis: z.infer<typeof redis> }
    | undefined;
  readonly resources: readonly ProtectedResource[];
}

export function loadOAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): OAuthRuntimeConfig {
  const pg = database.safeParse({
    host: env["OAUTH_DATABASE_HOST"],
    port: env["OAUTH_DATABASE_PORT"],
    database: env["OAUTH_DATABASE_NAME"],
    user: env["OAUTH_DATABASE_USER"],
    password: env["OAUTH_DATABASE_PASSWORD"],
  });
  const listen = port.safeParse(env["OAUTH_PORT"] ?? "3001");
  const listenAddress = env["OAUTH_LISTEN_ADDRESS"];
  if (listenAddress !== undefined && isIP(listenAddress) === 0) {
    throw new Error("Invalid OAuth listen address");
  }
  if (!pg.success || !listen.success) {
    throw new Error("Invalid OAuth runtime configuration");
  }
  const options = loadOAuthOptions(env);
  const mcp = parseMcpConfig(env["MCP_CONFIG"]);
  if (mcp && (!options || mcp.resource !== options.issuer + mcpPath)) {
    throw new Error("Invalid MCP configuration");
  }
  const runtime = {
    ...(listenAddress ? { listenAddress } : {}),
    database: pg.data,
    port: listen.data,
    resources: mcp ? [createMcpResource(mcp.resource)] : [],
  };
  if (!options) {
    return { ...runtime, issuer: undefined };
  }
  const sessionStore = redis.safeParse({
    host: env["OAUTH_REDIS_HOST"],
    port: env["OAUTH_REDIS_PORT"],
  });
  if (!sessionStore.success) {
    throw new Error("Invalid OAuth session store configuration");
  }
  return { ...runtime, issuer: { options, redis: sessionStore.data } };
}
