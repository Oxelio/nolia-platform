import { execFile } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { buildApplicationModule } from "../../../apps/api/src/composition-root/application.module.js";
import { createDatabase } from "../../../apps/api/src/composition-root/database.module.js";
import { createRedis } from "../../../apps/api/src/composition-root/redis.module.js";
import { loadConfig } from "../../../apps/api/src/config/app.config.js";
import { buildServer } from "../../../apps/api/src/server.js";
import { buildFixtureAdmission } from "../../../apps/api/test/manual-oauth/admission.js";
import {
  routeFixtureBackends,
  startOAuthFixture,
} from "../../../apps/api/test/manual-oauth/oauth-process.js";

export const permissions = {
  account: "account.read",
  read: "notifications.preferences.read",
  write: "notifications.preferences.write",
} as const;
export const initialClientPermission = permissions.read;
export const clientId = "mcp-feasibility-" + randomBytes(6).toString("hex");
export const writeOnlyClientId = clientId + "-write-test";
export const redirectUri = "https://client.example.test/callback";

const requireFromApi = createRequire(
  new URL("../../../apps/api/package.json", import.meta.url),
);
const importApiPackage = (name: string) =>
  import(pathToFileURL(requireFromApi.resolve(name)).href);

function port(name: string) {
  const value = process.env[name];
  if (!value || !/^[1-9]\d{0,4}$/u.test(value) || Number(value) > 65535) {
    throw new Error("Set the published Compose port in " + name);
  }
  return value;
}

function configure(issuer: string) {
  const key = () => randomBytes(32).toString("base64url");
  const signing = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  const database = {
    DATABASE_HOST: "127.0.0.1",
    DATABASE_PORT: port("MCP_SPIKE_PG_PORT"),
    DATABASE_NAME: "iam_mcp_spike",
  };
  const publicOAuth = {
    DELEGATED_OAUTH_ISSUER: issuer,
    DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: JSON.stringify([key()]),
  };
  const apiLogin = { user: "mcp_spike_api", password: key() };
  const oauthLogin = { user: "mcp_spike_oauth", password: key() };
  const gatewayLogin = { user: "mcp_spike_mcp_gateway", password: key() };
  const oauthDatabase = {
    OAUTH_DATABASE_USER: oauthLogin.user,
    OAUTH_DATABASE_PASSWORD: oauthLogin.password,
  };
  const preparation = {
    ...database,
    PREPARATION_DATABASE_USER: "mcp_spike",
    PREPARATION_DATABASE_PASSWORD: process.env["MCP_SPIKE_PG_PASSWORD"],
    API_DATABASE_USER: apiLogin.user,
    API_DATABASE_PASSWORD: apiLogin.password,
    WORKER_DATABASE_USER: "mcp_spike_worker",
    WORKER_DATABASE_PASSWORD: key(),
    MCP_GATEWAY_DATABASE_USER: gatewayLogin.user,
    MCP_GATEWAY_DATABASE_PASSWORD: gatewayLogin.password,
    ...oauthDatabase,
    OAUTH_ALLOW_PROTOCOL_RESET: "false",
  };
  const redis = {
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: port("MCP_SPIKE_REDIS_PORT"),
  };
  const oauth = {
    ...database,
    ...redis,
    ...publicOAuth,
    ...oauthDatabase,
    DELEGATED_OAUTH_CONFIG: JSON.stringify({
      cookieKeys: [key()],
      artifactKeys: [key()],
      bindingKeys: [key()],
      jwks: {
        keys: [
          {
            ...signing.export({ format: "jwk" }),
            kid: "fixture",
            alg: "ES256",
            use: "sig",
          },
        ],
      },
    }),
  };
  Object.assign(process.env, {
    ...database,
    ...redis,
    DELEGATED_OAUTH_ISSUER: issuer,
    DATABASE_USER: apiLogin.user,
    DATABASE_PASSWORD: apiLogin.password,
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: "9",
    SMTP_USERNAME: "mcp_spike",
    SMTP_PASSWORD: key(),
    SMTP_FROM_ADDRESS: "spike@example.test",
    SMTP_VERIFY_URL: issuer + "/verify",
    SMTP_RECOVERY_URL: issuer + "/recovery",
    SMTP_DELETION_CANCELLATION_URL: issuer + "/cancel-deletion",
    SECURITY_ENCRYPTION_KEY: key(),
    WEB_ORIGIN: issuer,
    COOKIE_SECURE: "true",
    TRUST_PROXY: "false",
    MCP_CONFIG: JSON.stringify({ enabled: false }),
  });
  return { preparation, oauth, oauthLogin, gatewayLogin };
}

export type CloseHook = (callback: () => unknown) => void;

interface PilotFixture {
  issuer: string;
  listenPort: number;
  keyFile: string;
  certFile: string;
  clients: { publicId: string; callback: string }[];
}

export async function startFixture(after: CloseHook, pilot?: PilotFixture) {
  const temporary = await mkdtemp(join(tmpdir(), "mcp-feasibility-"));
  after(() => rm(temporary, { recursive: true, force: true }));
  const certFile = pilot?.certFile ?? join(temporary, "cert.pem");
  const keyFile = pilot?.keyFile ?? join(temporary, "key.pem");
  if (!pilot)
    await promisify(execFile)(process.env["MCP_SPIKE_OPENSSL"] ?? "openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ]);
  const [key, cert] = await Promise.all([
    readFile(keyFile),
    readFile(certFile),
  ]);
  const knownRoots = getCACertificates("default");
  if (!pilot) {
    setDefaultCACertificates([...knownRoots, cert.toString("utf8")]);
    after(() => setDefaultCACertificates(knownRoots));
  }
  const spki = new X509Certificate(cert).publicKey.export({
    type: "spki",
    format: "der",
  });
  const pin = createHash("sha256").update(spki).digest("base64");
  const server = createServer({ key, cert });
  after(async () => {
    server.closeAllConnections();
    await promisify(server.close).call(server);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pilot?.listenPort ?? 0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a loopback listener");
  const issuer = pilot?.issuer ?? "https://127.0.0.1:" + String(address.port);
  const { preparation, oauth, oauthLogin, gatewayLogin } = configure(issuer);
  Reflect.deleteProperty(process.env, "MCP_SPIKE_PG_PASSWORD");
  try {
    await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "src/scripts/migrate-up.ts"],
      {
        cwd: fileURLToPath(new URL("../../../apps/api/", import.meta.url)),
        env: { ...process.env, ...preparation },
        timeout: 20_000,
      },
    );
  } catch {
    throw new Error("Failed to prepare the MCP fixture database");
  }
  const config = loadConfig();
  const db = createDatabase(config.database);
  after(() => db.destroy());
  const oauthDb = createDatabase({ ...config.database, ...oauthLogin });
  after(() => oauthDb.destroy());
  async function expireAccessTokens(accountId: string) {
    await oauthDb
      .updateTable("iam_oauth_access_tokens")
      .set({ expires_at: new Date(0) })
      .where("account_id", "=", accountId)
      .execute();
  }
  const redis = createRedis(config.redis);
  after(() => redis.quit());
  const resource = {
    id: "mcp-spike",
    uri: issuer + "/mcp",
    permissions: [
      { code: permissions.account, description: "Read account summary" },
      { code: permissions.read, description: "Read notification preferences" },
      {
        code: permissions.write,
        description: "Change notification preferences",
      },
    ],
  };
  const other = {
    ...resource,
    id: "mcp-spike-other",
    uri: issuer + "/other-resource",
  };

  await db
    .insertInto("iam_delegated_clients")
    .values(
      (pilot?.clients ?? [{ publicId: clientId, callback: redirectUri }]).map(
        (client) => ({
          id: randomUUID(),
          public_id: client.publicId,
          display_name: "MCP feasibility client",
          redirect_uris: [client.callback],
          enabled: true,
          revision: 1,
          policies: JSON.stringify(
            [resource, other].map(({ id }) => ({
              resourceId: id,
              required: [initialClientPermission],
              optional: [permissions.account, permissions.write],
            })),
          ),
        }),
      ),
    )
    .execute();
  if (!pilot)
    await db
      .insertInto("iam_delegated_clients")
      .values({
        id: randomUUID(),
        public_id: writeOnlyClientId,
        display_name: "Independent write probe",
        redirect_uris: [redirectUri],
        enabled: true,
        revision: 1,
        policies: JSON.stringify([
          {
            resourceId: resource.id,
            required: [permissions.write],
            optional: [],
          },
        ]),
      })
      .execute();
  const { sql } = await importApiPackage("kysely");
  const withFence = (run: () => Promise<void>) =>
    db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(728194002)`.execute(trx);
      await run();
    });

  const { SessionEntity, UserIdentifierValueObject } = await importApiPackage(
    "@architecture/iam/domain",
  );
  const { RedisSessionAdapter } = await importApiPackage(
    "@architecture/iam-session-redis",
  );
  const sessions = new RedisSessionAdapter(redis);
  async function account(username: string | null, email: string) {
    const userId = UserIdentifierValueObject.generate();
    const at = new Date();
    await db
      .insertInto("iam_users")
      .values({
        id: userId.value,
        role: "user",
        status: "active",
        session_version: 1,
        created_at: at,
        updated_at: at,
      })
      .execute();
    await db
      .insertInto("iam_login_identities")
      .values([
        {
          id: randomUUID(),
          user_id: userId.value,
          kind: "email",
          normalized_value: email,
          verification_status: "verified",
          verified_at: at,
          created_at: at,
          updated_at: at,
        },
        ...(username
          ? [
              {
                id: randomUUID(),
                user_id: userId.value,
                kind: "username" as const,
                normalized_value: username,
                verification_status: "not_required" as const,
                created_at: at,
                updated_at: at,
              },
            ]
          : []),
      ])
      .execute();
    const session = SessionEntity.createForUser({
      userId,
      userSessionVersion: 1,
      expiresAt: new Date(Date.now() + 600_000),
    });
    await sessions.save(session);
    return {
      id: userId.value as string,
      sid: session.identifier.value as string,
    };
  }

  const resources = [resource, other];
  const issuerProcess = await startOAuthFixture(resources, oauth);
  after(() => issuerProcess.close());
  const admission = await buildFixtureAdmission(
    {
      host: config.database.host,
      port: config.database.port,
      database: config.database.name,
      ...gatewayLogin,
    },
    oauth.DELEGATED_OAUTH_ACCESS_TOKEN_KEYS,
    resources,
  );
  after(() => admission.close());
  const module = await buildApplicationModule(resources);
  const api = await buildServer(() => Promise.resolve(module));
  after(() => api.close());
  return {
    account,
    api,
    expireAccessTokens,
    module: { ...module, admitResource: admission.admit },
    routing: routeFixtureBackends(api.routing, issuerProcess.routing),
    server,
    temporary,
    resource,
    other,
    issuer,
    certFile,
    pin,
    withFence,
  };
}
