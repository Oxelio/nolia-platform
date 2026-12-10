import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import { UserIdentifierValueObject } from "@architecture/iam/domain";
import type { IamDatabase } from "@architecture/iam-persistence-kysely";
import {
  type AccessTokenClaims,
  createAccessTokenCodec,
  KyselyAccessTokenStore,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import {
  mcpBootstrapPermission,
  mcpPermissions,
  mcpResourceId,
} from "@architecture/mcp-resource";
import { createPostgresDatabase } from "@architecture/postgres-runtime";
import {
  prepareDatabase,
  type RuntimeLogin,
} from "@architecture/postgres-runtime/preparation";
import { sql } from "kysely";
import { expect, it, vi } from "vitest";

import type { Intent } from "./binding.js";
import { loadGatewayConfig } from "./config.js";
import { type Execute, initializeExecution } from "./execution.js";

const integrationUrl = process.env["IAM_INTEGRATION_DATABASE_URL"];
const issuer = "https://issuer.example.test";
const audience = `${issuer}/mcp`;
const createdAt = new Date("2026-01-02T03:04:05.000Z");
const email = "private@example.test";
const auditTopic = "audit.entry-accepted";

type Database = ReturnType<typeof createPostgresDatabase>;

it.skipIf(!integrationUrl)(
  "uses the restricted Gateway login for IAM, Audit, and cross-process revocation ordering",
  async () => {
    const adminUrl = new URL(integrationUrl ?? "");
    if (adminUrl.pathname !== "/iam_refactor_test") {
      throw new Error("Expected disposable integration database");
    }
    const suffix = randomUUID().replaceAll("-", "");
    const database = `iam_refactor_test_mcp_${suffix}`;
    const databaseUrl = new URL(database, adminUrl);
    const login = (prefix: string) => ({
      user: `${prefix}_${suffix}`,
      password: randomUUID(),
    });
    const logins = {
      api: login("api"),
      oauth: login("oauth"),
      worker: login("worker"),
      mcpGateway: login("gateway"),
    };
    const admin = createPostgresDatabase({ connectionString: adminUrl.href });
    const owner = createPostgresDatabase({
      connectionString: databaseUrl.href,
    });
    function connectionUrl({ user, password }: RuntimeLogin) {
      const url = new URL(databaseUrl);
      url.username = user;
      url.password = password;
      return url.href;
    }
    const oauth = createPostgresDatabase({
      connectionString: connectionUrl(logins.oauth),
    });
    const tokenKeys = [randomBytes(32)] as const;
    let gateway: Awaited<ReturnType<typeof initializeExecution>> | undefined;
    let revoker: Awaited<ReturnType<typeof startRevoker>> | undefined;
    try {
      await sql`create database ${sql.id(database)}`.execute(admin);
      await prepareDatabase(owner, logins);
      const config = loadGatewayConfig({
        MCP_CONFIG: JSON.stringify({ enabled: true, resource: audience }),
        DELEGATED_OAUTH_ISSUER: issuer,
        DELEGATED_OAUTH_ACCESS_TOKEN_KEYS: JSON.stringify(
          tokenKeys.map((key) => key.toString("base64url")),
        ),
        MCP_GATEWAY_CONFIG: JSON.stringify({
          trustedProxyAddress: "127.0.0.1",
          publicListen: { address: "127.0.0.1", port: 3002 },
          privateListen: { address: "127.0.0.1", port: 3003 },
          tls: { caFile: "unused", certFile: "unused", keyFile: "unused" },
          peer: {
            identity: "protocol.fixture.test",
            endpoint: "https://protocol.fixture.test:3004/protocol",
          },
        }),
        MCP_GATEWAY_DATABASE_HOST: databaseUrl.hostname,
        MCP_GATEWAY_DATABASE_PORT: databaseUrl.port,
        MCP_GATEWAY_DATABASE_NAME: database,
        MCP_GATEWAY_DATABASE_USER: logins.mcpGateway.user,
        MCP_GATEWAY_DATABASE_PASSWORD: logins.mcpGateway.password,
      });
      if (!config) {
        throw new Error("Expected an enabled Gateway fixture");
      }
      await expect(
        initializeExecution({
          ...config,
          database: { ...config.database, ...logins.api },
        }),
      ).rejects.toThrow("runtime_privileges");
      const execution = await initializeExecution(config);
      gateway = execution;
      const account = await seedConnection(
        owner,
        oauth,
        tokenKeys,
        "fixture.username",
      );
      const emailOnly = await seedConnection(
        owner,
        oauth,
        tokenKeys,
        null,
        false,
      );
      const invoke = (intent: Intent, credential?: string) =>
        execution.execute({
          intent,
          credential,
          deadline: performance.now() + 6_000,
          signal: new AbortController().signal,
        });
      const summary = { operation: "get_my_account" } as const;
      const preferences = {
        operation: "get_notification_preferences",
      } as const;
      const setEmail = (enabled: boolean) =>
        ({
          operation: "set_notification_preference",
          arguments: { channel: "email", enabled },
        }) as const;
      await expect(
        invoke({ operation: "bootstrap" }, account.token),
      ).resolves.toEqual({ kind: "ok" });
      await expect(invoke(summary, account.token)).resolves.toEqual({
        kind: "ok",
        data: {
          identifier: "fixture.username",
          creationDate: "2026-01-02",
        },
      });
      await expect(invoke(summary, emailOnly.token)).resolves.toEqual({
        kind: "ok",
        data: {
          identifier: "••••@••••",
          creationDate: "2026-01-02",
          emailVerified: true,
        },
      });
      await expect(invoke(preferences, account.readOnlyToken)).resolves.toEqual(
        {
          kind: "ok",
          data: {
            preferences: ["email", "slack", "sms"].map((channel) => ({
              channel,
              enabled: true,
            })),
            canChange: false,
          },
        },
      );

      await expect(invoke(summary)).resolves.toEqual({ kind: "missing" });
      await expect(invoke(summary, randomUUID())).resolves.toEqual({
        kind: "invalid",
      });
      for (const credential of [
        account.expiredToken,
        account.wrongAudienceToken,
      ]) {
        await expect(invoke(setEmail(false), credential)).resolves.toEqual({
          kind: "invalid",
        });
      }
      await expect(
        invoke(setEmail(false), account.readOnlyToken),
      ).resolves.toEqual({ kind: "insufficient" });
      await expect(invoke(setEmail(false), emailOnly.token)).resolves.toEqual({
        kind: "denied",
      });
      await expect(
        owner
          .selectFrom("notification_preferences")
          .select("user_id")
          .execute(),
      ).resolves.toEqual([]);
      const denied = await owner
        .selectFrom("messaging_outbox")
        .select(["payload", "context"])
        .select(sql<string>`context->>'actorType'`.as("actor_type"))
        .where("topic", "=", auditTopic)
        .execute();
      expect(denied).toHaveLength(6);
      expect(denied).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            context: {
              actorType: "user",
              actorId: account.accountId,
              subjectId: account.accountId,
            },
            payload: expect.objectContaining({
              type: "iam.delegated-authorization-denied",
              result: "denied",
            }),
          }),
        ]),
      );
      expect(
        denied.filter(({ actor_type }) => actor_type === "anonymous"),
      ).toHaveLength(4);
      const audit = JSON.stringify(denied);
      for (const privateValue of [
        email,
        account.token,
        account.readOnlyToken,
        account.expiredToken,
        account.wrongAudienceToken,
        emailOnly.token,
      ]) {
        expect(audit).not.toContain(privateValue);
      }

      const report = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        await sql`revoke insert (context) on messaging_outbox from ${sql.id(logins.mcpGateway.user)}`.execute(
          owner,
        );
        await expect(invoke(summary)).resolves.toEqual({ kind: "missing" });
        expect(report).toHaveBeenCalledExactlyOnceWith(
          { eventId: expect.any(String) },
          "Audit durable acceptance failed; event lost",
        );
        const persisted = await owner
          .selectFrom("messaging_outbox")
          .select("id")
          .where("topic", "=", auditTopic)
          .execute();
        expect(persisted).toHaveLength(denied.length);
      } finally {
        report.mockRestore();
        await sql`grant insert (context) on messaging_outbox to ${sql.id(logins.mcpGateway.user)}`.execute(
          owner,
        );
      }

      await expect(invoke(setEmail(false), account.token)).resolves.toEqual({
        kind: "ok",
        data: { channel: "email", enabled: false },
      });
      await expect(invoke(setEmail(false), account.token)).resolves.toEqual({
        kind: "ok",
        data: { channel: "email", enabled: false },
      });
      await expect(invoke(preferences, account.token)).resolves.toEqual({
        kind: "ok",
        data: {
          preferences: [
            { channel: "email", enabled: false },
            { channel: "slack", enabled: true },
            { channel: "sms", enabled: true },
          ],
          canChange: true,
        },
      });
      await expect(
        owner
          .selectFrom("notification_preferences")
          .select(["user_id", "channel", "enabled"])
          .execute(),
      ).resolves.toEqual([
        { user_id: account.accountId, channel: "email", enabled: false },
      ]);
      await verifyExecutionFailures(
        owner,
        logins.mcpGateway.user,
        execution.execute,
        account,
        denied.length,
      );
      const peer = await startRevoker(connectionUrl(logins.api), account);
      revoker = peer;
      // Hold the preference row so the admitted exchange cannot finish before revocation commits.
      const { completion } = await owner
        .transaction()
        .execute(async (transaction) => {
          await transaction
            .selectFrom("notification_preferences")
            .select("user_id")
            .where("user_id", "=", account.accountId)
            .forUpdate()
            .executeTakeFirstOrThrow();
          const completion = invoke(setEmail(true), account.token);
          await vi.waitFor(
            async () => {
              const waiting = await sql<{ locked: boolean }>`select exists (
            select 1 from pg_stat_activity where usename = ${logins.mcpGateway.user}
              and wait_event_type = 'Lock' and query like 'insert into "notification_preferences"%'
          ) as locked`.execute(owner);
              expect(waiting.rows[0]?.locked).toBe(true);
            },
            { interval: 10, timeout: 400 },
          );
          await peer.revoke();
          const revoked = await transaction
            .selectFrom("iam_delegated_grants")
            .select("revoked_at")
            .where("id", "=", account.grantId)
            .executeTakeFirstOrThrow();
          expect(revoked.revoked_at).toBeInstanceOf(Date);
          return { completion };
        });
      await expect(completion).resolves.toEqual({
        kind: "ok",
        data: { channel: "email", enabled: true },
      });
      await expect(invoke(setEmail(false), account.token)).resolves.toEqual({
        kind: "invalid",
      });
      await expect(
        owner
          .selectFrom("notification_preferences")
          .select(["user_id", "enabled"])
          .execute(),
      ).resolves.toEqual([{ user_id: account.accountId, enabled: true }]);
    } finally {
      await Promise.allSettled([
        gateway?.close(),
        revoker?.close(),
        oauth.destroy(),
        owner.destroy(),
      ]);
      try {
        await sql`drop database if exists ${sql.id(database)}`.execute(admin);
        const roles = Object.values(logins).map(({ user }) => sql.id(user));
        await sql`drop role if exists ${sql.join(roles)}`.execute(admin);
      } finally {
        await admin.destroy();
      }
    }
  },
  45_000,
);

async function verifyExecutionFailures(
  owner: Database,
  gatewayUser: string,
  execute: Execute,
  { accountId, token }: { accountId: string; token: string },
  deniedCount: number,
) {
  const role = sql.id(gatewayUser);
  const summary = { operation: "get_my_account" } as const;
  const setEmail = {
    operation: "set_notification_preference",
    arguments: { channel: "email", enabled: true },
  } as const;
  const invoke = (intent: Intent, signal = new AbortController().signal) =>
    execute({
      intent,
      credential: token,
      signal,
      deadline: performance.now() + 6_000,
    });
  const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await expect(invoke(setEmail, AbortSignal.abort())).resolves.toEqual({
      kind: "unavailable",
    });

    await owner.transaction().execute(async (transaction) => {
      // This is the IAM administrative fence shared by admission and lifecycle changes.
      await sql`select pg_advisory_xact_lock(728194002)`.execute(transaction);
      await expect(invoke(setEmail)).resolves.toEqual({ kind: "unavailable" });
    });

    await sql`revoke select (payload) on iam_oauth_access_tokens from ${role}`.execute(
      owner,
    );
    try {
      await expect(invoke(setEmail)).resolves.toEqual({ kind: "technical" });
    } finally {
      await sql`grant select (payload) on iam_oauth_access_tokens to ${role}`.execute(
        owner,
      );
    }

    await sql`revoke select (created_at) on iam_users from ${role}`.execute(
      owner,
    );
    try {
      await expect(invoke(summary)).resolves.toEqual({
        kind: "operationTechnical",
      });
    } finally {
      await sql`grant select (created_at) on iam_users to ${role}`.execute(
        owner,
      );
    }

    await owner.transaction().execute(async (transaction) => {
      await transaction
        .selectFrom("notification_preferences")
        .select("user_id")
        .where("user_id", "=", accountId)
        .where("channel", "=", "email")
        .forUpdate()
        .executeTakeFirstOrThrow();
      await expect(invoke(setEmail)).resolves.toEqual({
        kind: "operationUnavailable",
      });
    });

    expect(report.mock.calls).toEqual([
      ["mcp_gateway.execution_unavailable"],
      ["mcp_gateway.execution_unavailable"],
      ["mcp_gateway.execution_failed"],
      ["mcp_gateway.execution_failed"],
      ["mcp_gateway.execution_unavailable"],
    ]);
    const auditRows = await owner
      .selectFrom("messaging_outbox")
      .select("id")
      .where("topic", "=", auditTopic)
      .execute();
    expect(auditRows).toHaveLength(deniedCount);
    await expect(
      owner
        .selectFrom("notification_preferences")
        .select(["user_id", "channel", "enabled"])
        .execute(),
    ).resolves.toEqual([
      { user_id: accountId, channel: "email", enabled: false },
    ]);
  } finally {
    report.mockRestore();
  }
}

async function startRevoker(
  databaseUrl: string,
  { accountId, grantId }: { accountId: string; grantId: string },
) {
  const peer = fork(
    fileURLToPath(new URL("../test/revoke-iam-fixture.ts", import.meta.url)),
    [],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      execArgv: ["--import", "tsx"],
      env: {
        PATH: process.env["PATH"],
        SystemRoot: process.env["SystemRoot"],
        MCP_REVOCATION_FIXTURE_DATABASE_URL: databaseUrl,
        MCP_REVOCATION_FIXTURE_ACCOUNT: accountId,
        MCP_REVOCATION_FIXTURE_GRANT: grantId,
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const exited = new Promise<void>((resolve) =>
    peer.once("close", () => resolve()),
  );
  async function receive() {
    const [message] = await Promise.race([
      once(peer, "message", { signal: AbortSignal.timeout(10_000) }),
      exited.then(() => {
        throw new Error("Revocation peer exited before acknowledgement");
      }),
    ]);
    return message as unknown;
  }
  async function close() {
    if (peer.exitCode === null && peer.signalCode === null) {
      peer.kill();
    }
    await exited;
  }
  try {
    expect(await receive()).toEqual({ type: "ready", pid: peer.pid });
    expect(peer.pid).not.toBe(process.pid);
    return {
      async revoke() {
        peer.send("revoke");
        expect(await receive()).toBe("revoked");
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function seedConnection(
  owner: Database,
  oauth: Database,
  keys: readonly [Buffer],
  username: string | null,
  allowWrite = true,
) {
  const accountId = UserIdentifierValueObject.generate().value;
  const clientId = randomUUID();
  const publicClientId = `fixture-${clientId}`;
  const grantId = randomUUID();
  const familyId = randomUUID();
  const optionalPermissions = [
    mcpPermissions.accountRead,
    ...(allowWrite ? [mcpPermissions.notificationPreferencesWrite] : []),
  ];
  const scope = [mcpBootstrapPermission, ...optionalPermissions];
  const entitlements = scope.map((code) => ({
    code,
    generation: randomUUID(),
  }));
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + 300;
  const expiry = new Date(expiresAt * 1000);
  await owner
    .insertInto("iam_users")
    .values({
      id: accountId,
      role: "user",
      status: "active",
      session_version: 1,
      created_at: createdAt,
      updated_at: createdAt,
    })
    .execute();
  await owner
    .insertInto("iam_login_identities")
    .values({
      id: randomUUID(),
      user_id: accountId,
      kind: username ? "username" : "email",
      normalized_value: username ?? email,
      verification_status: username ? "not_required" : "verified",
      verified_at: username ? null : createdAt,
      created_at: createdAt,
      updated_at: createdAt,
    })
    .execute();
  await owner
    .insertInto("iam_delegated_clients")
    .values({
      id: clientId,
      public_id: publicClientId,
      display_name: "Synthetic MCP client",
      redirect_uris: ["https://client.example.test/callback"],
      enabled: true,
      revision: 1,
      policies: JSON.stringify([
        {
          resourceId: mcpResourceId,
          required: [mcpBootstrapPermission],
          optional: optionalPermissions,
        },
      ]),
    })
    .execute();
  await owner
    .insertInto("iam_delegated_grants")
    .values({
      id: grantId,
      account_id: accountId,
      client_id: clientId,
      resource_id: mcpResourceId,
      permissions: JSON.stringify(entitlements),
      authorized_at: createdAt,
    })
    .execute();
  const iam = oauth.$pickTables<keyof IamDatabase>();
  const codec = createAccessTokenCodec(keys);
  return iam.transaction().execute(async (transaction) => {
    await transaction
      .insertInto("iam_oauth_families")
      .values({
        id: familyId,
        account_id: accountId,
        client_id: clientId,
        grant_id: grantId,
        authority: JSON.stringify({
          accountId,
          clientId,
          grantId,
          resourceId: mcpResourceId,
          entitlements,
        }),
        expires_at: expiry,
      })
      .execute();
    const store = new KyselyAccessTokenStore(transaction);
    async function issue(
      tokenScope: readonly string[],
      overrides: Partial<
        Pick<AccessTokenClaims, "audience" | "issuedAt" | "expiresAt">
      > = {},
    ) {
      const token = randomBytes(32).toString("base64url");
      const index = codec.index(token);
      const claims: AccessTokenClaims = {
        accountId,
        familyId,
        publicClientId,
        audience,
        scope: tokenScope.join(" "),
        issuedAt,
        expiresAt,
        ...overrides,
      };
      await store.saveAccessToken({
        index,
        accountId,
        familyId,
        expiresAt: new Date(claims.expiresAt * 1000),
        payload: codec.seal(claims, index),
      });
      return token;
    }
    return {
      accountId,
      grantId,
      token: await issue(scope),
      readOnlyToken: await issue([mcpBootstrapPermission]),
      expiredToken: await issue(scope, {
        issuedAt: issuedAt - 120,
        expiresAt: issuedAt - 60,
      }),
      wrongAudienceToken: await issue(scope, {
        audience: `${issuer}/different-resource`,
      }),
    };
  });
}
