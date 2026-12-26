import { createHash, randomUUID } from "node:crypto";

import {
  AcceptAuditEntryUseCase,
  createAuditAccountExporter,
  createAuditQueries,
  createAuditRetention,
} from "@architecture/audit/application";
import { KyselyAuditRepositoryAdapter } from "@architecture/audit-persistence-kysely";
import { Sha256AuditPseudonymizerAdapter } from "@architecture/audit-sha256";
import {
  PasswordValidation,
  PublishedIamPolicies,
  ResetRecoveredPasswordUseCase,
} from "@architecture/iam/application";
import {
  AuthorizationGrant,
  ClientApplication,
  DEFAULT_SECURITY_POLICY,
  LoginIdentifierValueObject,
  LoginIdentityEntity,
  PasswordAuthenticatorEntity,
  SessionEntity,
  UserEntity,
  UserIdentifierValueObject,
  UserRoleValueObject,
} from "@architecture/iam/domain";
import { NodemailerEmailSenderAdapter } from "@architecture/iam-email-nodemailer";
import { Argon2PasswordHasherAdapter } from "@architecture/iam-password-argon2";
import {
  type IamDatabase,
  initializeIamConfiguration,
  KyselyAccountDeletionAdapter,
  KyselyAccountExportAdapter,
  KyselyCriticalConfigurationConfirmationAdapter,
  KyselyDelegatedAuthorizationAdapter,
  KyselyDeliveryEligibilityReader,
  KyselyIamUnitOfWorkAdapter,
  KyselyLoginIdentityAdapter,
  KyselyMfaAdapter,
  KyselyPasswordAuthenticatorAdapter,
  KyselyPasswordRecoveryAdapter,
  KyselyPublishedConfigurationReader,
  KyselySecurityConfigurationAdapter,
  KyselyUserAdapter,
} from "@architecture/iam-persistence-kysely";
import { RedisSessionAdapter } from "@architecture/iam-session-redis";
import { KyselyOutboxWriterAdapter } from "@architecture/messaging-persistence-kysely";
import {
  getAllMigrations,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";
import { prepareDatabase } from "@architecture/postgres-runtime/preparation";
import Fastify from "fastify";
import { Redis } from "ioredis";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import { Migrator } from "kysely/migration";
import { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { authPlugin } from "#app/auth";
import { bindPrivateProfiles } from "#composition-root/agent-profiles.module";
import type { AppDatabase } from "#composition-root/database.module";
import { buildIamModule } from "#composition-root/iam.module";
import { registerHttpAudit } from "#helpers/register-http-audit";
import { buildClientAdministrationRoutes } from "#iam/routes/client-administration.routes";
import { buildConnectedApplicationsRoutes } from "#iam/routes/connected-applications.routes";
import { buildIamRoutes } from "#iam/routes/index";
import { buildSecurityRoutes } from "#iam/security/security.routes";
import { errorHandler } from "#types/error-handler";

import { NodeSecurityTokensAdapter } from "./node-security-tokens.adapter.js";
import { RedisRecoveryOriginLimiterAdapter } from "./redis-recovery-origin-limiter.adapter.js";

const databaseUrl = process.env["IAM_INTEGRATION_DATABASE_URL"],
  redisUrl = process.env["IAM_INTEGRATION_REDIS_URL"];
if (Boolean(databaseUrl) !== Boolean(redisUrl)) {
  throw new Error("Both IAM integration URLs are required");
}
const enabled = Boolean(databaseUrl && redisUrl);
const clientResource = {
  id: "synthetic-oauth",
  uri: "https://resource.example.test/account",
  permissions: [
    { code: "read", description: "Read" },
    { code: "write", description: "Write" },
  ],
};
describe.skipIf(!enabled)("IAM PostgreSQL/Redis security boundaries", () => {
  let db: Kysely<AppDatabase>,
    iamDb: Kysely<IamDatabase>,
    apiDb: Kysely<AppDatabase>,
    apiConnectionString: string,
    redis: Redis,
    admin: Pool;
  let module: Awaited<ReturnType<typeof buildIamModule>>;
  let connectedQueries: string[] | undefined;
  const suffix = randomUUID().replaceAll("-", "");
  const testDatabase = `iam_refactor_test_security_${suffix}`;
  const apiLogin = { user: `api_${suffix}`, password: randomUUID() };
  const workerLogin = { user: `worker_${suffix}`, password: randomUUID() };
  const oauthLogin = { user: `oauth_${suffix}`, password: randomUUID() };
  const gatewayLogin = {
    user: `mcp_gateway_${suffix}`,
    password: randomUUID(),
  };
  const usersCreated: string[] = [];
  const tokens = new NodeSecurityTokensAdapter(),
    hasher = new Argon2PasswordHasherAdapter();
  const outbox = (trx: Kysely<IamDatabase>) =>
    new KyselyOutboxWriterAdapter(trx as never);
  it.each(["revocation", "expiration"] as const)(
    "does not recreate a session when %s interleaves with activity tracking",
    async (invalidation) => {
      const userId = UserIdentifierValueObject.generate();
      const session = SessionEntity.createForUser({
        userId,
        userSessionVersion: 1,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const key = `session:${session.identifier.value}`;
      const index = `user-sessions:${userId.value}`;
      const adapter = new RedisSessionAdapter(redis);
      const concurrent = redis.duplicate();
      let releaseRead!: () => void;
      let signalRead!: () => void;
      const resumeRead = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const readReached = new Promise<void>((resolve) => {
        signalRead = resolve;
      });
      try {
        await concurrent.ping();
        await adapter.save(session);
        const initialScore = await concurrent.zscore(
          index,
          session.identifier.value,
        );
        expect(initialScore).toBe(String(session.expiresAt.getTime()));

        // Pause the activity update after Redis returns the old record.
        const get = redis.get.bind(redis);
        const read = vi
          .spyOn(redis, "get")
          .mockImplementationOnce(async (sessionKey) => {
            const snapshot = await get(sessionKey);
            signalRead();
            await resumeRead;
            return snapshot;
          });
        const activity = adapter.updateLastActivity(
          session.identifier,
          new Date(session.lastActivityAt.getTime() + 1_000),
        );
        try {
          expect(
            await Promise.race([
              readReached.then(() => true),
              activity.then(() => false),
            ]),
          ).toBe(true);
          if (invalidation === "revocation") {
            await new RedisSessionAdapter(concurrent).delete(
              session.identifier,
            );
          } else {
            // Force Redis expiration, without waiting on wall-clock timing.
            await concurrent.pexpireat(key, 1);
          }
          expect(await concurrent.get(key)).toBeNull();
          releaseRead();
          await activity;

          expect(await concurrent.get(key)).toBeNull();
          expect(await concurrent.pttl(key)).toBe(-2);
          expect(await concurrent.zscore(index, session.identifier.value)).toBe(
            invalidation === "revocation" ? null : initialScore,
          );
        } finally {
          releaseRead();
          await activity.catch(() => undefined);
          read.mockRestore();
        }
      } finally {
        await concurrent.del(key, index);
        await concurrent.quit();
      }
    },
  );

  it.each(["older", "newer"] as const)(
    "preserves the latest activity, expiry, metadata and index when the paused update is %s",
    async (pausedUpdate) => {
      const userId = UserIdentifierValueObject.generate();
      const session = SessionEntity.createForUser({
        userId,
        userSessionVersion: 1,
        expiresAt: new Date(Date.now() + 60_000),
        client: { type: "browser", name: "test", deviceType: "desktop" },
        network: { ipAddress: "192.0.2.1" },
      });
      const key = `session:${session.identifier.value}`;
      const index = `user-sessions:${userId.value}`;
      const adapter = new RedisSessionAdapter(redis);
      const concurrent = redis.duplicate();
      try {
        await concurrent.ping();
        await adapter.save(session);
        const initial = await redis.get(key);
        const initialExpiry = await redis.pexpiretime(key);
        const initialScore = await redis.zscore(
          index,
          session.identifier.value,
        );
        const older = new Date(session.lastActivityAt.getTime() + 1_000);
        const newer = new Date(session.lastActivityAt.getTime() + 2_000);
        const [paused, competing] =
          pausedUpdate === "older" ? [older, newer] : [newer, older];

        const get = redis.get.bind(redis);
        const read = vi
          .spyOn(redis, "get")
          .mockImplementationOnce(async (sessionKey) => {
            const snapshot = await get(sessionKey);
            await new RedisSessionAdapter(concurrent).updateLastActivity(
              session.identifier,
              competing,
            );
            return snapshot;
          });
        try {
          await adapter.updateLastActivity(session.identifier, paused);
        } finally {
          read.mockRestore();
        }

        expect(initial).not.toBeNull();
        expect(initialScore).not.toBeNull();
        const updated = await redis.get(key);
        expect(updated).not.toBeNull();
        expect(JSON.parse(updated ?? "{}")).toEqual({
          ...JSON.parse(initial ?? "{}"),
          lastActivityAt: newer.toISOString(),
        });
        expect(initialExpiry).toBeGreaterThan(Date.now());
        expect(await redis.pexpiretime(key)).toBe(initialExpiry);
        expect(await redis.zscore(index, session.identifier.value)).toBe(
          initialScore,
        );
      } finally {
        await concurrent.del(key, index);
        await concurrent.quit();
      }
    },
  );

  it("counts recovery attempts atomically without relying on Audit delivery", async () => {
    const fingerprint = randomUUID(),
      key = `iam:recovery-origin:${fingerprint}`;
    const limiter = new RedisRecoveryOriginLimiterAdapter(redis);
    try {
      const counts = await Promise.all(
        Array.from({ length: 12 }, () =>
          limiter.countRecent(fingerprint, new Date(Date.now() - 3_600_000)),
        ),
      );
      expect(counts.sort((a, b) => a - b)).toEqual(
        Array.from({ length: 12 }, (_, i) => i),
      );
      await redis.zadd(key, 0, "expired-attempt");
      expect(
        await limiter.countRecent(
          fingerprint,
          new Date(Date.now() - 3_600_000),
        ),
      ).toBe(12);
    } finally {
      await redis.del(key);
    }
  });

  beforeAll(async () => {
    if (!databaseUrl || !redisUrl) {
      throw new Error("Missing integration endpoints");
    }
    if (
      !new URL(databaseUrl).pathname.slice(1).startsWith("iam_refactor_test")
    ) {
      throw new Error(
        "IAM integration database name must start with iam_refactor_test",
      );
    }
    admin = new Pool({ connectionString: databaseUrl });
    const createDatabase = new Kysely<AppDatabase>({
      dialect: new PostgresDialect({ pool: admin }),
    });
    await sql`create database ${sql.id(testDatabase)}`.execute(createDatabase);
    const url = new URL(databaseUrl);
    url.pathname = "/" + testDatabase;
    db = new Kysely<AppDatabase>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: url.href,
          options: "-c search_path=public",
        }),
      }),
    });
    iamDb = db.$pickTables<keyof IamDatabase>();
    await prepareDatabase(db, {
      api: apiLogin,
      worker: workerLogin,
      oauth: oauthLogin,
      mcpGateway: gatewayLogin,
    });
    url.username = apiLogin.user;
    url.password = apiLogin.password;
    apiConnectionString = url.href;
    apiDb = new Kysely<AppDatabase>({
      log(event) {
        if (event.level === "query") {
          connectedQueries?.push(event.query.sql);
        }
      },
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: apiConnectionString,
          options: "-c search_path=public",
        }),
      }),
    });
    await verifyRuntimeDatabase(apiDb, "api", apiLogin.user);
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
    await redis.ping();
    module = await buildIamModule(
      apiDb,
      redis,
      new NodemailerEmailSenderAdapter(
        "localhost",
        1025,
        "",
        "",
        "test@example.test",
        "http://localhost/verify",
      ),
      outbox(apiDb.$pickTables<keyof IamDatabase>()),
      createAuditAccountExporter(
        new KyselyAuditRepositoryAdapter(apiDb as never),
      ),
      new AcceptAuditEntryUseCase(
        outbox(apiDb.$pickTables<keyof IamDatabase>()),
        new Sha256AuditPseudonymizerAdapter(),
      ),
      {
        profiles: {
          exportFor: (user) => bindPrivateProfiles(apiDb).list(user),
        },
        encryptionKey: "integration-test-key",
        recoveryUrl: "http://localhost/recovery",
        deletionCancellationUrl: "http://localhost/cancellation",
        delegatedResources: [clientResource],
      },
    );
  }, 30000);
  afterAll(async () => {
    if (redis) {
      const sessions = new RedisSessionAdapter(redis);
      for (const id of usersCreated) {
        const user = await db
          .selectFrom("iam_users")
          .select("id")
          .where("id", "=", id)
          .executeTakeFirst();
        if (user) {
          const root = await new KyselyUserAdapter(iamDb).findById(
            await seedIdentifier(id),
          );
          if (root) {
            await sessions.deleteAllForUser(root.identifier);
          }
        }
      }
      await redis.quit();
    }
    await apiDb?.destroy();
    await db?.destroy();
    if (admin) {
      try {
        const owner = new Kysely<AppDatabase>({
          dialect: new PostgresDialect({ pool: admin }),
        });
        await sql`drop database if exists ${sql.id(testDatabase)}`.execute(
          owner,
        );
        await sql`drop role if exists ${sql.id(workerLogin.user)}, ${sql.id(apiLogin.user)}, ${sql.id(oauthLogin.user)}, ${sql.id(gatewayLogin.user)}`.execute(
          owner,
        );
      } finally {
        await admin.end();
      }
    }
  }, 30000);
  async function seedIdentifier(id: string) {
    const { UserIdentifierValueObject } =
      await import("@architecture/iam/domain");
    const result = UserIdentifierValueObject.create(id);
    if (!result.success) {
      throw new Error("Invalid fixture id");
    }
    return result.value;
  }
  async function account(administrator = false) {
    const user = UserEntity.create();
    if (administrator) {
      user.changeRole(UserRoleValueObject.admin());
    }
    const users = new KyselyUserAdapter(iamDb, outbox(iamDb)),
      identities = new KyselyLoginIdentityAdapter(iamDb, outbox(iamDb)),
      passwords = new KyselyPasswordAuthenticatorAdapter(iamDb, outbox(iamDb));
    await users.save(user);
    usersCreated.push(user.identifier.value);
    const login = LoginIdentifierValueObject.create(
      "email",
      `${user.identifier.value}@example.test`,
    );
    if (!login.success) {
      throw new Error("Invalid fixture email");
    }
    const identity = LoginIdentityEntity.create({
      userId: user.identifier,
      login: login.value,
      verificationRequired: true,
    });
    identity.verify();
    await identities.save(identity);
    const plain = (
      await import("@architecture/iam/domain")
    ).PasswordPlainValueObject.create("initial long account password");
    if (!plain.success) {
      throw new Error("Invalid fixture password");
    }
    const authenticator = PasswordAuthenticatorEntity.create({
      userId: user.identifier,
      passwordHash: await hasher.hash(plain.value),
    });
    await passwords.save(authenticator);
    return { user, authenticator, users, identities, passwords };
  }

  async function seedDelegation(
    user: UserEntity,
    permissions = ["read"],
    publicId = randomUUID(),
  ) {
    const registered = ClientApplication.register(publicId, "Synthetic client");
    if (!registered.success) {
      throw new Error(registered.error.code);
    }
    const accountId = user.identifier.value;
    const clientId = registered.value.state.id;
    const grant = AuthorizationGrant.authorize(
      { accountId, clientId, resourceId: clientResource.id },
      permissions,
      new Date(),
    );
    const delegated = new KyselyDelegatedAuthorizationAdapter(iamDb, outbox);
    await delegated.write(null, (writer) =>
      writer.saveClient(registered.value, accountId),
    );
    await delegated.write(null, (writer) =>
      writer.saveClient(
        ClientApplication.rehydrate({
          ...registered.value.state,
          enabled: true,
          revision: 1,
          policies: [
            {
              resourceId: clientResource.id,
              required: ["read"],
              optional: ["write"],
            },
          ],
        }),
        accountId,
      ),
    );
    await delegated.write(accountId, (writer) => writer.saveGrant(grant));
    return grant.state.id;
  }

  function delegatedEpoch(user: UserEntity) {
    return db
      .selectFrom("iam_delegated_account_epochs")
      .select("epoch")
      .where("account_id", "=", user.identifier.value)
      .executeTakeFirst();
  }

  function delegatedFacts(user: UserEntity, reason?: string) {
    const query = db
      .selectFrom("messaging_outbox")
      .select(["id", "payload", "context"])
      .where("topic", "=", "iam.delegated-grants-revoked")
      .where("aggregate_id", "=", user.identifier.value);
    return (
      reason ? query.where(sql<string>`payload->>'reason'`, "=", reason) : query
    ).execute();
  }

  async function verifyDelegatedRevocation(
    user: UserEntity,
    grantId: string,
    reason: string,
  ) {
    const grant = await db
      .selectFrom("iam_delegated_grants")
      .select("revoked_at")
      .where("id", "=", grantId)
      .executeTakeFirstOrThrow();
    expect(grant.revoked_at).toBeInstanceOf(Date);
    const facts = await delegatedFacts(user, reason);
    expect(facts).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          userId: user.identifier.value,
          reason,
          affectedGrantCount: 1,
        }),
      }),
    ]);
  }
  beforeEach(async () => {
    await db
      .updateTable("iam_users")
      .set({ role: "user" })
      .where("role", "=", "admin")
      .execute();
    await db
      .updateTable("iam_security_config_revisions")
      .set({
        values: JSON.stringify(DEFAULT_SECURITY_POLICY),
        representation_version: 2,
      })
      .where("status", "=", "published")
      .execute();
  });
  async function oldSession(user: UserEntity, duration = 60_000) {
    const session = SessionEntity.rehydrate({
      identifier: SessionEntity.createForUser({
        userId: user.identifier,
        userSessionVersion: user.sessionVersion,
        expiresAt: new Date(Date.now() + duration),
      }).identifier,
      userId: user.identifier,
      userSessionVersion: user.sessionVersion,
      createdAt: new Date(Date.now() - 3_600_000),
      lastActivityAt: new Date(),
      expiresAt: new Date(Date.now() + duration),
    });
    await new RedisSessionAdapter(redis).saveEnforcingMaximum(session, 10);
    return session;
  }
  async function criticalCommand(user: UserEntity, session: SessionEntity) {
    const current = await module.configuration.readPublished();
    const values = structuredClone(current.values);
    values.accounts.deletionGraceDays++;
    return {
      actorId: user.identifier.value,
      sessionId: session.identifier.value,
      expectedVersion: current.version,
      values,
      justification: "Review deletion grace period",
      confirmedCritical: true,
      password: "initial long account password",
    };
  }

  it("invalidates consent on an effective login replacement even without grants, and ignores unchanged input", async () => {
    const f = await account();
    const sender = vi
      .spyOn(NodemailerEmailSenderAdapter.prototype, "sendVerificationEmail")
      .mockResolvedValue(undefined);
    const change = module.iam.accounts.changeEmail;
    try {
      const userId = f.user.identifier.value;
      expect(
        (await change.execute({ userId, email: `${userId}@example.test` }))
          .success,
      ).toBe(true);
      expect(await delegatedEpoch(f.user)).toBeUndefined();
      const replacement = {
        userId,
        email: `replacement-${userId}@example.test`,
      };
      expect((await change.execute(replacement)).success).toBe(true);
      expect(await delegatedEpoch(f.user)).toEqual({ epoch: "1" });
      expect(await delegatedFacts(f.user)).toEqual([]);
      expect((await change.execute(replacement)).success).toBe(true);
      expect(await delegatedEpoch(f.user)).toEqual({ epoch: "1" });
      expect(sender).toHaveBeenCalledOnce();
      const grant = await seedDelegation(f.user);
      expect(
        (await change.execute({ userId, email: `next-${userId}@example.test` }))
          .success,
      ).toBe(true);
      await verifyDelegatedRevocation(f.user, grant, "login_identity_replaced");
    } finally {
      sender.mockRestore();
    }
  });

  it("revokes independently on MFA activation, backup-code regeneration and enabled MFA deactivation", async () => {
    const { user, users } = await account();
    const activationGrant = await seedDelegation(user);
    const store = await enableStepUpMfa(user, ["fixture-code-A"]);
    await verifyDelegatedRevocation(user, activationGrant, "mfa_activated");
    const regenerationGrant = await seedDelegation(user);
    expect(
      await store.replaceBackupCodes(
        user.identifier.value,
        [tokens.hash("fixture-code-B")],
        new Date(),
      ),
    ).toBe(true);
    await verifyDelegatedRevocation(
      user,
      regenerationGrant,
      "backup_codes_regenerated",
    );
    expect((await users.findById(user.identifier))?.sessionVersion).toBe(
      user.sessionVersion,
    );
    const deactivationGrant = await seedDelegation(user);
    user.invalidateSessions();
    expect(await store.disable(user)).toBe(true);
    await verifyDelegatedRevocation(user, deactivationGrant, "mfa_deactivated");
    user.invalidateSessions();
    expect(await store.disable(user)).toBe(false);
    expect(await delegatedEpoch(user)).toEqual({ epoch: "3" });
    expect(await delegatedFacts(user)).toHaveLength(3);
  });

  it("revokes on the first suspension and leaves the revoked lifecycle in place on reactivation", async () => {
    const { user } = await account();
    const { user: administrator } = await account(true);
    const grant = await seedDelegation(user);
    const command = {
      userId: user.identifier.value,
      actorUserId: administrator.identifier.value,
    };
    expect(
      (await module.iam.administration.suspendUser.execute(command)).success,
    ).toBe(true);
    expect(
      (await module.iam.administration.suspendUser.execute(command)).success,
    ).toBe(true);
    expect(
      (await module.iam.administration.activateUser.execute(command)).success,
    ).toBe(true);
    await verifyDelegatedRevocation(user, grant, "account_suspended");
    expect(await delegatedEpoch(user)).toEqual({ epoch: "1" });
    expect(await delegatedFacts(user)).toHaveLength(1);
  });
  async function enableStepUpMfa(user: UserEntity, codes: string[]) {
    const store = new KyselyMfaAdapter(iamDb, outbox);
    const now = new Date();
    const sealedSecret = "fixture for backup-code verification";
    const confirmationId = randomUUID();
    expect(
      await store.beginEnrollment(
        {
          userId: user.identifier.value,
          sealedSecret,
          enrollmentExpiresAt: new Date(now.getTime() + 60_000),
          enabledAt: null,
          lastCounter: null,
        },
        now,
      ),
    ).toBe(true);
    expect(
      await store.confirmEnrollment({
        userId: user.identifier.value,
        sealedSecret,
        counter: Math.floor(now.getTime() / 30_000),
        backupHashes: codes.map((code) => tokens.hash(code)),
        confirmationId,
        now,
      }),
    ).toBe(true);
    user.invalidateSessions();
    expect(await store.activate({ user, confirmationId, now })).toBe(true);
    return store;
  }
  it("publishes and restores critical configuration from the same old session and consumes each recovery code once", async () => {
    const { user } = await account(true);
    await enableStepUpMfa(user, ["EXAMPLEBACKUP001", "EXAMPLEBACKUP002"]);
    const session = await oldSession(user);
    const key = `session:${session.identifier.value}`;
    const originalSession = await redis.get(key);
    const before = await module.configuration.readPublished();
    const command = await criticalCommand(user, session);
    const publish = module.iam.administration.publishConfiguration;
    const restore = module.iam.administration.restoreConfiguration;
    expect(await publish.execute(command)).toMatchObject({
      success: false,
      error: { code: "security_configuration.confirmation_refused" },
    });
    const published = await publish.execute({
      ...command,
      mfaCode: "EXAMPLEBACKUP001",
    });
    expect(published.success).toBe(true);
    if (!published.success) {
      throw new Error("Expected critical publication to succeed");
    }
    const restoreCommand = {
      ...command,
      revisionId: before.id,
      expectedVersion: published.value.version,
    };
    expect(
      await restore.execute({ ...restoreCommand, mfaCode: "EXAMPLEBACKUP001" }),
    ).toMatchObject({
      success: false,
      error: { code: "security_configuration.confirmation_refused" },
    });
    expect(
      await restore.execute({ ...restoreCommand, mfaCode: "EXAMPLEBACKUP002" }),
    ).toMatchObject({
      success: true,
      value: { effective: before.values },
    });
    expect(await redis.get(key)).toBe(originalSession);
    expect(await module.configuration.readPublished()).toMatchObject({
      origin: "restoration",
      restoredFromRevisionId: before.id,
    });
    const ledger = await db
      .selectFrom("iam_critical_configuration_attempts")
      .select("timestamps")
      .where("user_id", "=", command.actorId)
      .executeTakeFirstOrThrow();
    expect(ledger.timestamps).toHaveLength(3);
    const events = await db
      .selectFrom("messaging_outbox")
      .selectAll()
      .execute();
    const recorded = JSON.stringify(events);
    for (const secret of [
      command.password,
      session.identifier.value,
      "EXAMPLEBACKUP001",
      "EXAMPLEBACKUP002",
    ]) {
      expect(recorded).not.toContain(secret);
    }
  });
  const connectedOrigin = "https://web.example.test";
  const connectedPath = "/iam/me/connected-applications";

  async function connectedApplicationsApi(user: UserEntity) {
    const session = await oldSession(user);
    const headers = {
      origin: connectedOrigin,
      cookie: `sid=${session.identifier.value}`,
    };
    const app = Fastify({ logger: false });
    const record = vi.fn();
    app.setErrorHandler(errorHandler);
    registerHttpAudit(app, { record });
    await app.register(authPlugin, {
      sessionCookieName: "sid",
      resolveSession: module.iam.authentication.resolveSession,
    });
    await app.register(
      buildConnectedApplicationsRoutes(
        module.iam.delegatedAuthorization,
        connectedOrigin,
      ),
      { prefix: "/iam" },
    );
    return { app, headers, session, record };
  }

  async function whileTransactionHolds(
    lock: (trx: Transaction<AppDatabase>) => Promise<unknown>,
    verify: () => Promise<void>,
  ) {
    const held = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const blocker = db.transaction().execute(async (trx) => {
      await lock(trx);
      held.resolve(undefined);
      await release.promise;
    });
    try {
      await Promise.race([held.promise, blocker]);
      await verify();
    } finally {
      release.resolve(undefined);
      await blocker;
    }
  }

  it("uses one owner-scoped current-grant query, distinguishes same-name clients and preserves public identity after renaming", async () => {
    const { user } = await account();
    const other = (await account()).user;
    const firstPublicId = randomUUID();
    const secondPublicId = randomUUID();
    const grant = await seedDelegation(user, ["read", "write"], firstPublicId);
    const second = await seedDelegation(user, ["read"], secondPublicId);
    const otherGrant = await seedDelegation(other);
    const { app, headers, session, record } =
      await connectedApplicationsApi(user);
    const path = connectedPath;
    try {
      expect((await app.inject({ url: path })).statusCode).toBe(401);
      const first = await db
        .selectFrom("iam_delegated_grants")
        .selectAll()
        .where("id", "=", grant)
        .executeTakeFirstOrThrow();
      await db
        .insertInto("iam_delegated_grants")
        .values(
          Array.from({ length: 24 }, () => ({
            ...first,
            id: randomUUID(),
            permissions: JSON.stringify(first.permissions),
            revoked_at: new Date(),
          })),
        )
        .execute();
      connectedQueries = [];
      const connected = await app.inject({ url: path, headers });
      const reads = connectedQueries.filter((query) =>
        query.includes("iam_delegated_"),
      );
      connectedQueries = undefined;
      expect(reads).toEqual([
        expect.stringMatching(
          /inner join "iam_delegated_clients".*"grant"\."revoked_at" is null/u,
        ),
      ]);
      expect(connected.statusCode).toBe(200);
      expect(connected.json().data).toEqual(
        expect.arrayContaining([
          {
            id: grant,
            applicationId: firstPublicId,
            applicationName: "Synthetic client",
            status: "active",
            resourceId: clientResource.id,
            authorizedAt: expect.any(String),
            permissions: [
              { code: "read", description: "Read", required: true },
              { code: "write", description: "Write", required: false },
            ],
          },
        ]),
      );
      expect(connected.json().data).toHaveLength(2);
      expect(connected.json().data).toContainEqual(
        expect.objectContaining({
          id: second,
          applicationId: secondPublicId,
          applicationName: "Synthetic client",
          status: "active",
        }),
      );
      expect(connected.body).not.toContain(otherGrant);
      expect(connected.body).not.toContain(session.identifier.value);
      expect(connected.body).not.toContain(first.client_id);
      expect(connected.body).not.toContain(first.permissions[0]?.generation);
      const archive = await new KyselyAccountExportAdapter(
        iamDb,
        outbox,
      ).readData(user.identifier.value);
      expect(
        archive?.delegatedAuthorizations.filter(
          ({ status }) => status === "revoked",
        ),
      ).toHaveLength(24);
      await db
        .updateTable("iam_delegated_clients")
        .set({ display_name: "Renamed synthetic client", revision: 2 })
        .where("id", "=", first.client_id)
        .execute();
      expect(
        (await app.inject({ url: path, headers })).json().data,
      ).toContainEqual(
        expect.objectContaining({
          id: grant,
          applicationId: firstPublicId,
          applicationName: "Renamed synthetic client",
          status: "active",
        }),
      );
      const withdraw = `${path}/${grant}/permissions/write`;
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: withdraw,
            headers: { ...headers, origin: "https://other.example.test" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `${path}/${otherGrant}`,
            headers,
          })
        ).statusCode,
      ).toBe(404);
      expect(record).toHaveBeenCalledWith(
        "iam.connected-applications.changed",
        "denied",
        expect.objectContaining({
          actorId: user.identifier.value,
          subjectId: user.identifier.value,
        }),
        expect.objectContaining({ statusCode: 404 }),
      );
      expect(JSON.stringify(record.mock.calls)).not.toContain(
        session.identifier.value,
      );
      expect(JSON.stringify(record.mock.calls)).not.toContain(otherGrant);
      expect(
        (await app.inject({ method: "DELETE", url: withdraw, headers }))
          .statusCode,
      ).toBe(204);
      const restricted = (await app.inject({ url: path, headers })).json().data;
      expect(
        restricted.find((item: { id: string }) => item.id === grant)
          ?.permissions,
      ).toEqual([{ code: "read", description: "Read", required: true }]);
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `${path}/${second}`,
            headers,
          })
        ).statusCode,
      ).toBe(204);
      const another = await seedDelegation(user);
      const priorFacts = new Set(
        (await delegatedFacts(user)).map(({ id }) => id),
      );
      expect(
        (await app.inject({ method: "DELETE", url: path, headers })).statusCode,
      ).toBe(204);
      const groupedFacts = (await delegatedFacts(user)).filter(
        ({ id }) => !priorFacts.has(id),
      );
      expect(groupedFacts).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            userId: user.identifier.value,
            reason: "user_revocation",
            affectedGrantCount: 2,
          }),
        }),
      ]);
      const revokedGrants = await db
        .selectFrom("iam_delegated_grants")
        .select("id")
        .where("id", "in", [grant, another])
        .where("revoked_at", "is not", null)
        .execute();
      expect(revokedGrants.map(({ id }) => id).sort()).toEqual(
        [grant, another].sort(),
      );
      expect(
        (await app.inject({ method: "DELETE", url: path, headers })).statusCode,
      ).toBe(204);
      expect(await delegatedFacts(user)).toHaveLength(priorFacts.size + 1);
      expect((await app.inject({ url: path, headers })).json()).toEqual({
        data: [],
      });
      expect(
        await module.iam.authentication.resolveSession.execute({
          sessionId: session.identifier.value,
        }),
      ).toMatchObject({ success: true });
      const remaining = await db
        .selectFrom("iam_delegated_grants")
        .select("revoked_at")
        .where("id", "=", otherGrant)
        .executeTakeFirstOrThrow();
      expect(remaining.revoked_at).toBeNull();
    } finally {
      connectedQueries = undefined;
      await app.close();
    }
  });

  it("times out connected-application reads and all final mutations behind the fence, then recovers", async () => {
    const { user } = await account();
    const grantId = await seedDelegation(user, ["read", "write"]);
    const { app, headers, record } = await connectedApplicationsApi(user);
    const target = `${connectedPath}/${grantId}`;
    try {
      await whileTransactionHolds(
        (trx) => sql`select pg_advisory_xact_lock(728194002)`.execute(trx),
        async () => {
          const results = await Promise.all([
            app.inject({ url: connectedPath, headers }),
            app.inject({ method: "DELETE", url: target, headers }),
            app.inject({
              method: "DELETE",
              url: `${target}/permissions/write`,
              headers,
            }),
            app.inject({ method: "DELETE", url: connectedPath, headers }),
          ]);
          for (const response of results) {
            expect(response.statusCode).toBe(500);
            expect(response.json()).toEqual({
              error: {
                code: "internal.unexpected_error",
                message: "Internal server error",
              },
            });
          }
        },
      );
      expect(await delegatedFacts(user)).toEqual([]);
      expect(await delegatedEpoch(user)).toBeUndefined();
      expect(record.mock.calls.map(([, outcome]) => outcome)).toEqual(
        Array.from({ length: 4 }, () => "technical_failure"),
      );
      const after = await app.inject({ url: connectedPath, headers });
      expect(after.json().data).toEqual([
        expect.objectContaining({
          id: grantId,
          status: "active",
          permissions: [
            { code: "read", description: "Read", required: true },
            { code: "write", description: "Write", required: false },
          ],
        }),
      ]);
      expect(
        (await app.inject({ method: "DELETE", url: target, headers }))
          .statusCode,
      ).toBe(204);
      await verifyDelegatedRevocation(user, grantId, "user_revocation");
    } finally {
      await app.close();
    }
  });

  it("bounds the account-row wait and withholds success when the revocation Outbox transaction fails at commit", async () => {
    const { user } = await account();
    const grantId = await seedDelegation(user);
    const { app, headers } = await connectedApplicationsApi(user);
    const revoke = () =>
      app.inject({ method: "DELETE", url: connectedPath, headers });
    try {
      await whileTransactionHolds(
        (trx) =>
          trx
            .selectFrom("iam_users")
            .select("id")
            .where("id", "=", user.identifier.value)
            .forUpdate()
            .execute(),
        async () => {
          expect((await revoke()).statusCode).toBe(500);
        },
      );
      await sql`
        create function reject_connected_outbox_at_commit() returns trigger
        language plpgsql as $$
        begin
          raise exception 'test deferred Outbox failure';
        end
        $$`.execute(db);
      try {
        await sql`
          create constraint trigger reject_connected_outbox_at_commit
          after insert on messaging_outbox deferrable initially deferred
          for each row when (new.topic = 'iam.delegated-grants-revoked')
          execute function reject_connected_outbox_at_commit()`.execute(db);
        const result = await revoke();
        expect(result.statusCode).toBe(500);
        expect(result.json()).toMatchObject({
          error: { code: "internal.unexpected_error" },
        });
        expect(result.body).not.toContain("test deferred Outbox failure");
        expect(await delegatedFacts(user)).toEqual([]);
        expect(await delegatedEpoch(user)).toBeUndefined();
        expect(
          (await app.inject({ url: connectedPath, headers })).json().data,
        ).toEqual([expect.objectContaining({ id: grantId, status: "active" })]);
      } finally {
        await sql`drop trigger if exists reject_connected_outbox_at_commit on messaging_outbox`.execute(
          db,
        );
        await sql`drop function reject_connected_outbox_at_commit()`.execute(
          db,
        );
      }
      expect((await revoke()).statusCode).toBe(204);
      await verifyDelegatedRevocation(user, grantId, "user_revocation");
    } finally {
      await app.close();
    }
  });

  it("preserves delegated admission after ordinary Web sign-out, session expiration and individual session revocation", async () => {
    const { user } = await account();
    const accountId = user.identifier.value;
    const grantId = await seedDelegation(user);
    const row = await db
      .selectFrom("iam_delegated_grants")
      .selectAll()
      .where("id", "=", grantId)
      .executeTakeFirstOrThrow();
    const authentication = module.iam.authentication;
    const admission = () =>
      module.iam.delegatedAuthorization.admit.execute({
        credential: {
          accountId,
          grantId,
          clientId: row.client_id,
          resourceId: row.resource_id,
          entitlements: row.permissions,
        },
        intendedResourceId: row.resource_id,
        permission: "read",
        scope: ["read"],
      });
    const signedOut = await oldSession(user);
    const revoked = await oldSession(user);
    const expired = await oldSession(user);
    for (const session of [signedOut, revoked, expired]) {
      expect(
        await authentication.resolveSession.execute({
          sessionId: session.identifier.value,
        }),
      ).toMatchObject({ success: true });
    }
    expect(
      await authentication.signOut.execute({
        sessionId: signedOut.identifier.value,
      }),
    ).toMatchObject({ success: true });
    expect(
      await authentication.resolveSession.execute({
        sessionId: signedOut.identifier.value,
      }),
    ).toMatchObject({ success: false });
    expect(await admission()).toEqual({ success: true, value: { accountId } });
    expect(
      await authentication.revokeCurrentUserSession.execute({
        actorUserId: accountId,
        sessionId: revoked.identifier.value,
      }),
    ).toMatchObject({ success: true });
    expect(
      await authentication.resolveSession.execute({
        sessionId: revoked.identifier.value,
      }),
    ).toMatchObject({ success: false });
    expect(await admission()).toEqual({ success: true, value: { accountId } });
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(expired.expiresAt.getTime());
    try {
      expect(
        await authentication.resolveSession.execute({
          sessionId: expired.identifier.value,
        }),
      ).toMatchObject({ success: false });
    } finally {
      clock.mockRestore();
    }
    expect(await admission()).toEqual({ success: true, value: { accountId } });
    expect(await delegatedFacts(user)).toEqual([]);
  });

  it("administers approved clients over first-party HTTP, revokes grants on disablement, and records only committed changes", async () => {
    const { user } = await account(true);
    const session = await oldSession(user);
    const other = await oldSession((await account()).user);
    const origin = "https://web.example.test";
    const app = Fastify({ logger: false });
    await app.register(authPlugin, {
      sessionCookieName: "sid",
      resolveSession: module.iam.authentication.resolveSession,
    });
    await app.register(
      buildClientAdministrationRoutes(module.iam.clientAdministration, origin),
    );
    try {
      const path = "/admin/delegated-clients";
      const headers = { origin, cookie: `sid=${session.identifier.value}` };
      expect(
        (
          await app.inject({
            method: "GET",
            url: path,
            headers: { cookie: `sid=${other.identifier.value}` },
          })
        ).statusCode,
      ).toBe(403);
      const input = {
        publicId: randomUUID(),
        displayName: "Synthetic integration client",
      };
      expect(
        (
          await app.inject({
            method: "POST",
            url: path,
            headers: { ...headers, origin: "https://elsewhere.example.test" },
            payload: input,
          })
        ).statusCode,
      ).toBe(403);
      const registered = await app.inject({
        method: "POST",
        url: path,
        headers,
        payload: input,
      });
      expect(registered.statusCode).toBe(201);
      const { data: client } = registered.json<{
        data: { id: string; enabled: boolean; revision: number };
      }>();
      expect(client).toMatchObject({ enabled: false, revision: 0 });
      const change = (payload: object) =>
        app.inject({
          method: "POST",
          url: `${path}/${client.id}/change`,
          headers,
          payload,
        });
      const confirmation = { password: "initial long account password" };
      const configure = {
        kind: "configure",
        redirectUris: [
          "https://client.example.test/callback-A",
          "https://client.example.test/callback-a",
        ],
        policies: [
          {
            resourceId: clientResource.id,
            required: ["read"],
            optional: ["write"],
          },
        ],
      };
      expect(
        (await change({ expectedRevision: 0, command: configure })).statusCode,
      ).toBe(403);
      expect(
        (
          await change({
            expectedRevision: 0,
            command: {
              ...configure,
              policies: [
                {
                  resourceId: clientResource.id,
                  required: ["invented"],
                  optional: [],
                },
              ],
            },
            confirmation,
          })
        ).statusCode,
      ).toBe(422);
      expect(
        (
          await change({
            expectedRevision: 0,
            command: configure,
            confirmation,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await change({
            expectedRevision: 1,
            command: {
              ...configure,
              redirectUris: configure.redirectUris.toReversed(),
            },
          })
        ).json(),
      ).toMatchObject({ data: { revision: 1 } });
      expect(
        (
          await change({
            expectedRevision: 0,
            command: { kind: "enable" },
            confirmation,
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await change({
            expectedRevision: 1,
            command: { kind: "enable" },
            confirmation,
          })
        ).statusCode,
      ).toBe(200);
      const accountId = user.identifier.value;
      const delegated = new KyselyDelegatedAuthorizationAdapter(iamDb, outbox);
      const grant = AuthorizationGrant.authorize(
        { accountId, clientId: client.id, resourceId: clientResource.id },
        ["read", "write"],
        new Date(),
      );
      await delegated.write(accountId, (writer) => writer.saveGrant(grant));
      expect(
        (
          await change({
            expectedRevision: 2,
            command: { kind: "disable" },
            confirmation,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await change({ expectedRevision: 3, command: { kind: "disable" } }))
          .statusCode,
      ).toBe(200);
      expect(
        (
          await change({
            expectedRevision: 3,
            command: { kind: "enable" },
            confirmation,
          })
        ).statusCode,
      ).toBe(200);
      await delegated.read(async (reader) => {
        expect(
          (await reader.grant(accountId, grant.state.id))?.state.revokedAt,
        ).toBeInstanceOf(Date);
      });
      const facts = await db
        .selectFrom("messaging_outbox")
        .select(["payload", "context"])
        .where("topic", "=", "iam.delegated-client-changed")
        .where("aggregate_id", "=", client.id)
        .execute();
      expect(facts).toHaveLength(5);
      expect(facts.map(({ payload }) => payload)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "registered", revision: 0 }),
          expect.objectContaining({ kind: "policy_changed", revision: 1 }),
          expect.objectContaining({ kind: "disabled", revision: 3 }),
        ]),
      );
      for (const fact of facts) {
        expect(fact.context).toMatchObject({
          actorId: accountId,
          subjectId: accountId,
        });
      }
      expect(JSON.stringify(facts)).not.toContain(session.identifier.value);
      expect(JSON.stringify(facts)).not.toContain(confirmation.password);
      await sql`create function fail_client_change_outbox() returns trigger language plpgsql as $$
        begin
          raise exception 'fixture outbox failure';
        end
      $$`.execute(db);
      await sql`create trigger fail_client_change_outbox before insert on messaging_outbox
        for each row when (new.topic = 'iam.delegated-client-changed')
        execute function fail_client_change_outbox()`.execute(db);
      try {
        expect(
          (
            await change({
              expectedRevision: 4,
              command: { kind: "rename", displayName: "Failed rename" },
            })
          ).statusCode,
        ).toBe(500);
        await delegated.read(async (reader) => {
          expect((await reader.client(client.id))?.state).toMatchObject({
            revision: 4,
            displayName: input.displayName,
          });
        });
      } finally {
        await sql`drop trigger fail_client_change_outbox on messaging_outbox`.execute(
          db,
        );
        await sql`drop function fail_client_change_outbox()`.execute(db);
      }
      expect(
        (await app.inject({ method: "GET", url: path, headers })).json(),
      ).toMatchObject({
        data: {
          resources: [clientResource],
          clients: expect.arrayContaining([
            expect.objectContaining({ id: client.id, enabled: true }),
          ]),
        },
      });
    } finally {
      await app.close();
    }
  });

  it("reserves exactly five client confirmations across sessions, independently of the configuration allowance", async () => {
    const { user } = await account(true);
    const accountId = user.identifier.value;
    const sessions = await Promise.all([oldSession(user), oldSession(user)]);
    const clients = module.iam.clientAdministration;
    const client = await clients.register.execute(
      { accountId, sessionId: sessions[0].identifier.value },
      {
        publicId: randomUUID(),
        displayName: "Attempt allowance",
      },
    );
    if (!client.success) {
      throw new Error("Expected test client registration");
    }
    await db
      .insertInto("iam_critical_configuration_attempts")
      .values({
        user_id: accountId,
        timestamps: Array.from({ length: 5 }, () => new Date()),
      })
      .execute();
    const command = {
      kind: "configure" as const,
      redirectUris: ["https://client.example.test/callback"],
      policies: [],
    };
    const attempts = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        clients.change.execute({
          actor: {
            accountId,
            sessionId: (index % 2 === 0 ? sessions[0] : sessions[1]).identifier
              .value,
          },
          clientId: client.value.id,
          expectedRevision: 0,
          command,
          confirmation: { password: "incorrect account password" },
        }),
      ),
    );
    expect(
      attempts.filter(
        (result) =>
          !result.success && result.error.code === "confirmation_refused",
      ),
    ).toHaveLength(5);
    expect(
      attempts.filter(
        (result) =>
          !result.success && result.error.code === "attempts_exhausted",
      ),
    ).toHaveLength(1);
    const ledger = await db
      .selectFrom("iam_critical_client_attempts")
      .select("timestamps")
      .where("user_id", "=", accountId)
      .executeTakeFirstOrThrow();
    expect(ledger.timestamps).toHaveLength(5);
    await sql`update iam_critical_client_attempts
      set timestamps = array[clock_timestamp() - interval '5 minutes 1 second']
      where user_id = ${accountId}`.execute(db);
    const changed = await Promise.all(
      sessions.map((session, index) =>
        clients.change.execute({
          actor: { accountId, sessionId: session.identifier.value },
          clientId: client.value.id,
          expectedRevision: 0,
          command: {
            ...command,
            redirectUris: [`https://client.example.test/callback-${index}`],
          },
          confirmation: { password: "initial long account password" },
        }),
      ),
    );
    expect(changed.filter(({ success }) => success)).toHaveLength(1);
    expect(changed).toContainEqual({
      success: false,
      error: { code: "revision_conflict" },
    });
  });
  it("shares five admissions across sessions, publication and restoration, and two instances", async () => {
    const { user } = await account(true);
    const sessions = await Promise.all([oldSession(user), oldSession(user)]);
    const first = await criticalCommand(user, sessions[0]);
    const alternateDb = new Kysely<AppDatabase>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: apiConnectionString,
          options: "-c search_path=public",
        }),
      }),
    });
    const alternateRedis = redis.duplicate();
    try {
      const another = await buildIamModule(
        alternateDb,
        alternateRedis,
        new NodemailerEmailSenderAdapter(
          "localhost",
          1025,
          "",
          "",
          "test@example.test",
          "http://localhost/verify",
        ),
        outbox(alternateDb.$pickTables<keyof IamDatabase>()),
        createAuditAccountExporter(
          new KyselyAuditRepositoryAdapter(alternateDb as never),
        ),
        new AcceptAuditEntryUseCase(
          outbox(alternateDb.$pickTables<keyof IamDatabase>()),
          new Sha256AuditPseudonymizerAdapter(),
        ),
        {
          profiles: {
            exportFor: (user) => bindPrivateProfiles(alternateDb).list(user),
          },
          encryptionKey: "integration-test-key",
          recoveryUrl: "http://localhost/recovery",
          deletionCancellationUrl: "http://localhost/cancellation",
        },
      );
      const current = await module.configuration.readPublished();
      const revision = await module.configuration.publish({
        ...first,
        changedKeys: ["accounts.deletionGraceDays"],
      });
      if (!revision || typeof revision === "string") {
        throw new Error("Could not seed restoration target");
      }
      const rejected = await Promise.all(
        Array.from({ length: 6 }, (_, index) => {
          const input = {
            ...first,
            expectedVersion: revision.version,
            password: "incorrect password",
          };
          return index % 2 === 0
            ? module.iam.administration.restoreConfiguration.execute({
                ...input,
                revisionId: current.id,
              })
            : another.iam.administration.publishConfiguration.execute({
                ...input,
                values: current.values,
                sessionId: sessions[1].identifier.value,
              });
        }),
      );
      const codes = rejected.flatMap((result) =>
        result.success ? [] : [result.error.code],
      );
      expect(
        codes.filter(
          (code) => code === "security_configuration.confirmation_refused",
        ),
      ).toHaveLength(5);
      expect(
        codes.filter(
          (code) =>
            code === "security_configuration.confirmation_attempts_exhausted",
        ),
      ).toHaveLength(1);
      const retry = {
        ...first,
        values: current.values,
        expectedVersion: revision.version,
      };
      expect(
        await another.iam.administration.publishConfiguration.execute(retry),
      ).toMatchObject({
        success: false,
        error: {
          code: "security_configuration.confirmation_attempts_exhausted",
        },
      });
      await sql`update iam_critical_configuration_attempts
        set timestamps = array[
          clock_timestamp() - interval '5 minutes',
          clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp()
        ]
        where user_id = ${first.actorId}`.execute(db);
      expect(
        await another.iam.administration.publishConfiguration.execute(retry),
      ).toMatchObject({ success: true });
      const ledger = await alternateDb
        .selectFrom("iam_critical_configuration_attempts")
        .select("timestamps")
        .where("user_id", "=", first.actorId)
        .executeTakeFirstOrThrow();
      expect(ledger.timestamps).toHaveLength(5);
      await new RedisSessionAdapter(redis).deleteAllForUser(user.identifier);
      await db
        .deleteFrom("iam_users")
        .where("id", "=", first.actorId)
        .execute();
      expect(
        await db
          .selectFrom("iam_critical_configuration_attempts")
          .select("user_id")
          .where("user_id", "=", first.actorId)
          .executeTakeFirst(),
      ).toBeUndefined();
    } finally {
      await alternateRedis.quit();
      await alternateDb.destroy();
    }
  }, 15_000);
  it("rejects missing authorization, known conflicts, unenrolled required MFA and expired attempts without reserving allowance", async () => {
    const { user } = await account(true);
    const session = await oldSession(user);
    const command = await criticalCommand(user, session);
    const publish = module.iam.administration.publishConfiguration;
    expect(
      await publish.execute({
        ...command,
        expectedVersion: command.expectedVersion + 1,
      }),
    ).toMatchObject({
      error: { code: "security_configuration.version_conflict" },
    });
    expect(await publish.execute({ ...command, sessionId: "" })).toMatchObject({
      error: { code: "authentication.unauthorized" },
    });
    expect(
      await publish.execute(command, performance.now() - 120_000),
    ).toMatchObject({
      error: { code: "security_configuration.confirmation_refused" },
    });
    const current = await module.configuration.readPublished();
    const values = structuredClone(current.values);
    values.authentication.mfaRequiredRoles = ["admin"];
    await db
      .updateTable("iam_security_config_revisions")
      .set({ values: JSON.stringify(values) })
      .where("id", "=", current.id)
      .execute();
    const proposed = structuredClone(command.values);
    proposed.authentication.mfaRequiredRoles = [];
    expect(
      await publish.execute({ ...command, values: proposed }),
    ).toMatchObject({
      error: { code: "security_configuration.confirmation_refused" },
    });
    expect(
      await db
        .selectFrom("iam_critical_configuration_attempts")
        .select("user_id")
        .where("user_id", "=", command.actorId)
        .executeTakeFirst(),
    ).toBeUndefined();
  });
  it.each([
    "revoked-before-read",
    "revoked-after-read",
    "expired-before-read",
    "expired-after-read",
  ] as const)(
    "checks the Redis boundary for a session %s",
    async (transition) => {
      const { user } = await account(true);
      const session = await oldSession(user);
      const command = await criticalCommand(user, session);
      const reached = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();
      const read = RedisSessionAdapter.prototype.findById;
      let lookups = 0;
      const spy = vi
        .spyOn(RedisSessionAdapter.prototype, "findById")
        .mockImplementation(async function (this: RedisSessionAdapter, id) {
          if (id.value !== session.identifier.value || ++lookups !== 2) {
            return read.call(this, id);
          }
          const snapshot = transition.endsWith("after-read")
            ? await read.call(this, id)
            : undefined;
          reached.resolve(undefined);
          await resume.promise;
          return snapshot === undefined ? read.call(this, id) : snapshot;
        });
      const attempt =
        module.iam.administration.publishConfiguration.execute(command);
      try {
        await Promise.race([
          reached.promise,
          attempt.then((outcome) => {
            throw new Error(
              "Confirmation finished before the test barrier: " +
                JSON.stringify(outcome),
            );
          }),
        ]);
        const key = `session:${session.identifier.value}`;
        if (transition === "expired-before-read") {
          await redis.pexpire(key, 1);
          await vi.waitFor(async () => expect(await redis.pttl(key)).toBe(-2));
        } else if (transition === "expired-after-read") {
          vi.spyOn(Date, "now").mockReturnValue(session.expiresAt.getTime());
        } else {
          await redis.del(key);
        }
        resume.resolve(undefined);
        const result = await attempt;
        expect(result).toMatchObject(
          transition === "revoked-after-read"
            ? { success: true }
            : {
                success: false,
                error: { code: "authentication.unauthorized" },
              },
        );
      } finally {
        resume.resolve(undefined);
        spy.mockRestore();
        vi.restoreAllMocks();
        await attempt.catch(() => undefined);
      }
    },
  );
  it.each([
    "password",
    "backup regeneration",
    "disable MFA",
    "activate MFA",
    "role change",
    "revision conflict",
  ] as const)(
    "rechecks %s after credential verification and before final authorization",
    async (mutation) => {
      const backupCode = "EXAMPLEBACKUP003";
      const { user } = await account(true);
      const other = await account(true);
      const mfa =
        mutation === "password" ||
        mutation === "activate MFA" ||
        mutation === "role change"
          ? undefined
          : await enableStepUpMfa(user, [backupCode]);
      const session = await oldSession(user);
      const command = await criticalCommand(user, session);
      const guard =
        KyselyCriticalConfigurationConfirmationAdapter.prototype.authorize;
      const reached = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();
      const spy = vi
        .spyOn(
          KyselyCriticalConfigurationConfirmationAdapter.prototype,
          "authorize",
        )
        .mockImplementation(async function (
          this: KyselyCriticalConfigurationConfirmationAdapter,
          ...args
        ) {
          reached.resolve(undefined);
          await resume.promise;
          return guard.apply(this, args);
        });
      const attempt = module.iam.administration.publishConfiguration.execute({
        ...command,
        ...(mfa ? { mfaCode: backupCode } : {}),
      });
      try {
        await Promise.race([
          reached.promise,
          attempt.then((outcome) => {
            throw new Error(
              "Confirmation finished before the test barrier: " +
                JSON.stringify(outcome),
            );
          }),
        ]);
        if (mutation === "password") {
          const replacement = "Cactus mirrors a quiet July sunrise 24!";
          expect(
            await module.iam.accounts.changePassword.execute({
              userId: command.actorId,
              currentPassword: command.password,
              password: replacement,
              passwordConfirmation: replacement,
            }),
          ).toMatchObject({ success: true });
        } else if (mutation === "backup regeneration") {
          expect(
            await mfa?.replaceBackupCodes(
              command.actorId,
              [tokens.hash("NEWBACKUP")],
              new Date(),
            ),
          ).toBe(true);
        } else if (mutation === "disable MFA") {
          user.invalidateSessions();
          expect(await mfa?.disable(user)).toBe(true);
        } else if (mutation === "activate MFA") {
          await enableStepUpMfa(user, [backupCode]);
        } else if (mutation === "role change") {
          expect(
            await module.iam.administration.assignUserRole.execute({
              userId: command.actorId,
              actorUserId: other.user.identifier.value,
              role: "user",
            }),
          ).toMatchObject({ success: true });
        } else {
          expect(
            await module.configuration.publish({
              actorId: other.user.identifier.value,
              values: DEFAULT_SECURITY_POLICY,
              expectedVersion: command.expectedVersion,
              justification: "Concurrent revision",
              changedKeys: [],
            }),
          ).toHaveProperty("id");
        }
        resume.resolve(undefined);
        const expected = {
          password: "authentication.unauthorized",
          "backup regeneration": "security_configuration.confirmation_refused",
          "disable MFA": "authentication.unauthorized",
          "activate MFA": "authentication.unauthorized",
          "role change": "administrator.unauthorized",
          "revision conflict": "security_configuration.version_conflict",
        }[mutation];
        expect(await attempt).toMatchObject({
          success: false,
          error: { code: expected },
        });
        if (mutation === "revision conflict") {
          const backup = await db
            .selectFrom("iam_mfa_backup_codes")
            .select("consumed_at")
            .where("user_id", "=", command.actorId)
            .executeTakeFirstOrThrow();
          expect(backup.consumed_at).toBeInstanceOf(Date);
        }
      } finally {
        resume.resolve(undefined);
        spy.mockRestore();
        await attempt.catch(() => undefined);
      }
    },
  );
  it.each(["storage failure", "technical timeout"] as const)(
    "releases SQL locks when the final Redis check has a %s and ignores late reads",
    async (failure) => {
      const { user } = await account(true);
      const session = await oldSession(user);
      const command = await criticalCommand(user, session);
      const reached = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();
      const lateRead = Promise.withResolvers<undefined>();
      const read = RedisSessionAdapter.prototype.findById;
      const technicalFailure = new Error("fixture Redis command failure");
      let lookups = 0;
      const spy = vi
        .spyOn(RedisSessionAdapter.prototype, "findById")
        .mockImplementation(async function (this: RedisSessionAdapter, id) {
          if (id.value !== session.identifier.value || ++lookups !== 2) {
            return read.call(this, id);
          }
          reached.resolve(undefined);
          if (failure === "storage failure") {
            throw technicalFailure;
          }
          await resume.promise;
          try {
            return await read.call(this, id);
          } finally {
            lateRead.resolve(undefined);
          }
        });
      const attempt =
        module.iam.administration.publishConfiguration.execute(command);
      const result = attempt.catch((error: unknown) => error);
      try {
        await Promise.race([
          reached.promise,
          attempt.then((outcome) => {
            throw new Error(
              "Confirmation finished before the test barrier: " +
                JSON.stringify(outcome),
            );
          }),
        ]);
        if (failure === "storage failure") {
          expect(await result).toBe(technicalFailure);
        } else {
          const locked = await sql<{ acquired: boolean }>`
            select pg_try_advisory_xact_lock(728194002) as acquired
          `.execute(db);
          expect(locked.rows[0]?.acquired).toBe(false);
          expect(await result).toMatchObject({
            message: "Critical configuration session lookup timed out",
          });
        }
        await db.transaction().execute(async (trx) => {
          await sql`set local lock_timeout = '500ms'`.execute(trx);
          await sql`select pg_advisory_xact_lock(728194002)`.execute(trx);
          await trx
            .selectFrom("iam_users")
            .select("id")
            .where("id", "=", command.actorId)
            .forUpdate()
            .executeTakeFirstOrThrow();
        });
        resume.resolve(undefined);
        if (failure === "technical timeout") {
          await lateRead.promise;
        }
        expect((await module.configuration.readPublished()).version).toBe(
          command.expectedVersion,
        );
      } finally {
        resume.resolve(undefined);
        spy.mockRestore();
        await result;
      }
    },
  );
  it("fails closed before credential verification if the attempt ledger is unavailable", async () => {
    const { user } = await account(true);
    const command = await criticalCommand(user, await oldSession(user));
    const password = vi.spyOn(Argon2PasswordHasherAdapter.prototype, "verify");
    await db.schema
      .alterTable("iam_critical_configuration_attempts")
      .renameTo("iam_critical_configuration_attempts_unavailable")
      .execute();
    try {
      await expect(
        module.iam.administration.publishConfiguration.execute(command),
      ).rejects.toMatchObject({ code: "42P01" });
      expect(password).not.toHaveBeenCalled();
      expect((await module.configuration.readPublished()).version).toBe(
        command.expectedVersion,
      );
    } finally {
      password.mockRestore();
      await db.schema
        .alterTable("iam_critical_configuration_attempts_unavailable")
        .renameTo("iam_critical_configuration_attempts")
        .execute();
    }
  });
  it.each(["password", "revision"] as const)(
    "preserves the independent publication guard after final authorization for %s changes",
    async (mutation) => {
      const { user } = await account(true);
      const command = await criticalCommand(user, await oldSession(user));
      const authorize =
        KyselyCriticalConfigurationConfirmationAdapter.prototype.authorize;
      const authorized = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();
      const spy = vi
        .spyOn(
          KyselyCriticalConfigurationConfirmationAdapter.prototype,
          "authorize",
        )
        .mockImplementation(async function (
          this: KyselyCriticalConfigurationConfirmationAdapter,
          ...args
        ) {
          const refusal = await authorize.apply(this, args);
          authorized.resolve(undefined);
          await resume.promise;
          return refusal;
        });
      const attempt =
        module.iam.administration.publishConfiguration.execute(command);
      try {
        await Promise.race([
          authorized.promise,
          attempt.then((result) => {
            throw new Error(
              "Expected confirmation to wait after authorization: " +
                JSON.stringify(result),
            );
          }),
        ]);
        if (mutation === "password") {
          const replacement = "Violets by the wooden bridge at sunrise 42!";
          expect(
            await module.iam.accounts.changePassword.execute({
              userId: command.actorId,
              currentPassword: command.password,
              password: replacement,
              passwordConfirmation: replacement,
            }),
          ).toMatchObject({ success: true });
        } else {
          expect(
            await module.configuration.publish({
              actorId: command.actorId,
              expectedVersion: command.expectedVersion,
              values: DEFAULT_SECURITY_POLICY,
              justification: "A newer revision",
              changedKeys: [],
            }),
          ).toHaveProperty("id");
        }
        resume.resolve(undefined);
        expect(await attempt).toMatchObject({
          success: false,
          error: {
            code:
              mutation === "password"
                ? "authentication.unauthorized"
                : "security_configuration.version_conflict",
          },
        });
      } finally {
        resume.resolve(undefined);
        spy.mockRestore();
        await attempt.catch(() => undefined);
      }
    },
  );
  it("publishes exactly one winner for concurrent administrators", async () => {
    const actor = await account(true);
    const store = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    const historyLength = (await store.history()).length;
    await initializeIamConfiguration(iamDb);
    const current = await store.readPublished();
    expect(
      await new KyselyPublishedConfigurationReader(iamDb).readPublished(),
    ).toEqual(current);
    const results = await Promise.all(
      [300, 600].map((duration) =>
        store.publish({
          actorId: actor.user.identifier.value,
          expectedVersion: current.version,
          values: {
            ...structuredClone(DEFAULT_SECURITY_POLICY),
            sessions: { userManagement: true, durationMinutes: duration },
          },
          justification: "Integration race",
          changedKeys: ["sessions.durationMinutes"],
        }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.history()).toHaveLength(historyLength + 1);
    const published = await db
      .selectFrom("iam_security_config_revisions")
      .selectAll()
      .where("status", "=", "published")
      .execute();
    expect(published).toHaveLength(1);
  });
  function resetUseCase(
    f: Awaited<ReturnType<typeof account>>,
    recovery: KyselyPasswordRecoveryAdapter,
    sessions = new RedisSessionAdapter(redis),
  ) {
    const config = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    return new ResetRecoveredPasswordUseCase(
      recovery,
      f.users,
      f.passwords,
      f.identities,
      new PublishedIamPolicies(config),
      new PasswordValidation(
        { evaluate: async () => "very_strong" },
        { isCommon: async () => false },
        { isCompromised: async () => false },
      ),
      hasher,
      tokens,
      sessions,
    );
  }
  async function recoveryFor(
    f: Awaited<ReturnType<typeof account>>,
    store = new KyselyPasswordRecoveryAdapter(iamDb, outbox),
  ) {
    const token = tokens.generate(),
      now = new Date();
    await store.issue({
      id: randomUUID(),
      userId: f.user.identifier.value,
      tokenHash: tokens.hash(token),
      emailFingerprint: tokens.hash(`${f.user.identifier.value}@example.test`),
      identityId: requiredFixture(
        await f.identities.findForUser(f.user.identifier, "email"),
      ).identifier.value,
      email: `${f.user.identifier.value}@example.test`,
      expiresAt: new Date(now.getTime() + 60000),
      now,
      maximumPerHour: 5,
    });
    return {
      store,
      input: {
        token,
        password: "a unique long replacement passphrase for testing",
        passwordConfirmation:
          "a unique long replacement passphrase for testing",
        context: { actorType: "anonymous" as const },
      },
    };
  }
  it("allows only one concurrent token consumption and commits the version and outbox", async () => {
    const f = await account(),
      recovery = await recoveryFor(f),
      useCase = resetUseCase(f, recovery.store);
    const grant = await seedDelegation(f.user);
    const outcomes = await Promise.all([
      useCase.execute(recovery.input),
      useCase.execute(recovery.input),
    ]);
    expect(outcomes.filter((result) => result.success)).toHaveLength(1);
    expect((await f.users.findById(f.user.identifier))?.sessionVersion).toBe(2);
    const events = await db
      .selectFrom("messaging_outbox")
      .selectAll()
      .where("topic", "=", "account.recovery.completed")
      .where("aggregate_id", "=", f.user.identifier.value)
      .execute();
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(recovery.input.token);
    await verifyDelegatedRevocation(
      f.user,
      grant,
      "recovery_password_replaced",
    );
    expect(await delegatedEpoch(f.user)).toEqual({ epoch: "1" });
  });
  it("serializes recovery and authenticated password replacement on the same account", async () => {
    const f = await account();
    const grant = await seedDelegation(f.user);
    const recovery = await recoveryFor(f);
    const newPassword = "an independent password change passphrase";
    const [recovered, changed] = await Promise.all([
      resetUseCase(f, recovery.store).execute(recovery.input),
      module.iam.accounts.changePassword.execute({
        userId: f.user.identifier.value,
        currentPassword: "initial long account password",
        password: newPassword,
        passwordConfirmation: newPassword,
      }),
    ]);
    expect(
      [recovered, changed].filter((outcome) => outcome.success),
    ).toHaveLength(1);
    await verifyDelegatedRevocation(
      f.user,
      grant,
      recovered.success ? "recovery_password_replaced" : "password_replaced",
    );
    expect(await delegatedFacts(f.user)).toHaveLength(1);
    expect(await delegatedEpoch(f.user)).toEqual({ epoch: "1" });
  });

  it("rolls back token consumption when the transactional outbox fails", async () => {
    const f = await account(),
      failure = new Error("outbox unavailable"),
      store = new KyselyPasswordRecoveryAdapter(iamDb, (trx) => ({
        append: async (events) => {
          await outbox(trx).append(events);
          if (
            events.some(({ topic }) => topic === "iam.delegated-grants-revoked")
          ) {
            throw failure;
          }
        },
      }));
    const recovery = await recoveryFor(f, store);
    const grant = await seedDelegation(f.user);
    await expect(resetUseCase(f, store).execute(recovery.input)).rejects.toBe(
      failure,
    );
    expect(
      (await store.find(tokens.hash(recovery.input.token)))?.consumedAt,
    ).toBeNull();
    expect((await f.users.findById(f.user.identifier))?.sessionVersion).toBe(1);
    expect(await delegatedEpoch(f.user)).toBeUndefined();
    expect(await delegatedFacts(f.user)).toEqual([]);
    expect(
      await db
        .selectFrom("iam_delegated_grants")
        .select("revoked_at")
        .where("id", "=", grant)
        .executeTakeFirst(),
    ).toEqual({ revoked_at: null });
  });
  it("rejects a stale Redis session even when post-commit cleanup fails", async () => {
    const f = await account(),
      sessions = new RedisSessionAdapter(redis),
      session = SessionEntity.createForUser({
        userId: f.user.identifier,
        userSessionVersion: 1,
        expiresAt: new Date(Date.now() + 60000),
      });
    await sessions.save(session);
    const recovery = await recoveryFor(f),
      failure = new Error("Redis cleanup unavailable");
    const failedCleanup = Object.create(sessions) as RedisSessionAdapter;
    failedCleanup.deleteAllForUser = async () => {
      throw failure;
    };
    await expect(
      resetUseCase(f, recovery.store, failedCleanup).execute(recovery.input),
    ).rejects.toBe(failure);
    expect(
      (
        await module.iam.authentication.resolveSession.execute({
          sessionId: session.identifier.value,
        })
      ).success,
    ).toBe(false);
  });
  it("consumes a backup factor once and bounds concurrent failed challenge attempts", async () => {
    const f = await account(),
      store = new KyselyMfaAdapter(iamDb, outbox),
      now = new Date(),
      sealedSecret = "sealed fixture";
    await store.beginEnrollment(
      {
        userId: f.user.identifier.value,
        sealedSecret,
        enrollmentExpiresAt: new Date(now.getTime() + 60000),
        enabledAt: null,
        lastCounter: null,
      },
      now,
    );
    const confirmationId = randomUUID();
    await store.confirmEnrollment({
      userId: f.user.identifier.value,
      sealedSecret,
      counter: Math.floor(Date.now() / 30000),
      backupHashes: [tokens.hash("BACKUP")],
      confirmationId,
      now,
    });
    f.user.invalidateSessions();
    expect(await store.activate({ user: f.user, confirmationId, now })).toBe(
      true,
    );
    expect(
      await store.beginEnrollment(
        {
          userId: f.user.identifier.value,
          sealedSecret: "replacement",
          enrollmentExpiresAt: new Date(now.getTime() + 60000),
          enabledAt: null,
          lastCounter: null,
        },
        now,
      ),
    ).toBe(false);
    const challenge = await store.beginChallenge({
      id: randomUUID(),
      userId: f.user.identifier.value,
      expiresAt: new Date(now.getTime() + 60000),
      maximumAttempts: 3,
      userSessionVersion: f.user.sessionVersion,
      now,
    });
    const successes = await Promise.all(
      [1, 2].map(() =>
        store.verify({
          userId: f.user.identifier.value,
          sealedSecret,
          counter: null,
          backupHash: tokens.hash("BACKUP"),
          challengeId: requiredFixture(challenge).id,
          now,
        }),
      ),
    );
    expect(successes.filter(Boolean)).toHaveLength(1);
    const next = await store.beginChallenge({
      id: randomUUID(),
      userId: f.user.identifier.value,
      expiresAt: new Date(now.getTime() + 60000),
      maximumAttempts: 3,
      userSessionVersion: f.user.sessionVersion,
      now,
    });
    await Promise.all(
      Array.from({ length: 8 }, () =>
        store.verify({
          userId: f.user.identifier.value,
          sealedSecret,
          counter: null,
          backupHash: tokens.hash("WRONG"),
          challengeId: requiredFixture(next).id,
          now,
        }),
      ),
    );
    expect(
      (await store.findChallenge(requiredFixture(next).id))?.attempts,
    ).toBe(3);
  });
  it("downloads an archive once under concurrent requests", async () => {
    const f = await account(),
      store = new KyselyAccountExportAdapter(iamDb, outbox),
      id = randomUUID(),
      now = new Date();
    await store.reserve(f.user.identifier.value, id, now);
    await store.complete(id, new Uint8Array([80, 75, 3, 4]), now);
    const downloads = await Promise.all([
      store.take(f.user.identifier.value, id, now),
      store.take(f.user.identifier.value, id, now),
    ]);
    expect(downloads.filter(Boolean)).toHaveLength(1);
    expect(
      (
        await db
          .selectFrom("iam_account_exports")
          .select("archive")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).archive,
    ).toBeNull();
  });
  it.each([
    ["changed grace period", 30, true, "grace_period_changed"],
    ["disabled deletion", 14, false, "disabled"],
  ] as const)(
    "rejects deletion transaction after publication of %s without side effects",
    async (_scenario, days, enabled, expected) => {
      const administrator = await account(true);
      const target = await account();
      const configuration = new KyselySecurityConfigurationAdapter(
        iamDb,
        outbox,
      );
      const published = await configuration.readPublished();
      const values = structuredClone(published.values);
      values.accounts.deletionGraceDays = days;
      values.accounts.deletion = enabled;
      expect(
        await configuration.publish({
          actorId: administrator.user.identifier.value,
          expectedVersion: published.version,
          values,
          justification: "Deletion confirmation integration",
          changedKeys: ["accounts.deletionGraceDays", "accounts.deletion"],
        }),
      ).not.toBeNull();

      const outboxBefore = (
        await db.selectFrom("messaging_outbox").select("id").execute()
      ).length;
      const store = new KyselyAccountDeletionAdapter(iamDb, outbox);
      const now = new Date();
      target.user.requestDeletion();
      const outcome = await store.request({
        user: target.user,
        previousStatus: "active",
        requireAnotherAdministrator: false,
        id: randomUUID(),
        tokenHash: tokens.hash(randomUUID()),
        now,
        scheduledFor: new Date(now.getTime() + 14 * 86_400_000),
        confirmedGracePeriodDays: 14,
      });
      expect(outcome).toBe(expected);
      expect(
        await db
          .selectFrom("iam_account_deletions")
          .select("id")
          .where("user_id", "=", target.user.identifier.value)
          .executeTakeFirst(),
      ).toBeUndefined();
      expect(
        (
          await db
            .selectFrom("iam_users")
            .select("status")
            .where("id", "=", target.user.identifier.value)
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe("active");
      expect(
        await db.selectFrom("messaging_outbox").select("id").execute(),
      ).toHaveLength(outboxBefore);
    },
  );

  it("rejects deletion when a concurrent policy publication holds the fence first", async () => {
    const administrator = await account(true);
    const target = await account();
    const configuration = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    const current = await configuration.readPublished();
    const values = structuredClone(current.values);
    values.accounts.deletionGraceDays = 30;
    const beforeOutbox = (
      await db.selectFrom("messaging_outbox").select("id").execute()
    ).length;

    const entered = barrier();
    const proceed = barrier();
    const gatedPublisher = new KyselySecurityConfigurationAdapter(
      iamDb,
      (transaction) => ({
        append: async (events) => {
          await outbox(transaction).append(events);
          // The revised policy is written, but the transaction still owns
          // both advisory locks until the test releases this barrier.
          entered.release();
          await proceed.wait;
        },
      }),
    );
    const publication = gatedPublisher.publish({
      actorId: administrator.user.identifier.value,
      expectedVersion: current.version,
      values,
      justification: "Publication-first deletion race",
      changedKeys: ["accounts.deletionGraceDays"],
    });

    let deletion: ReturnType<KyselyAccountDeletionAdapter["request"]> | null =
      null;
    try {
      await entered.wait;
      const now = new Date();
      target.user.requestDeletion();
      deletion = new KyselyAccountDeletionAdapter(iamDb, outbox).request({
        user: target.user,
        previousStatus: "active",
        requireAnotherAdministrator: false,
        id: randomUUID(),
        tokenHash: tokens.hash(randomUUID()),
        now,
        scheduledFor: new Date(now.getTime() + 14 * 86_400_000),
        confirmedGracePeriodDays: 14,
      });

      await vi.waitFor(
        async () => {
          const locks = await sql<{ waiting: boolean }>`
            select exists (
              select 1 from pg_locks
              where locktype = 'advisory'
                and granted = false
                and classid = 0::oid
                and objid = 728194002::oid
            ) as waiting
          `.execute(db);
          expect(locks.rows[0]?.waiting).toBe(true);
        },
        { timeout: 5000, interval: 25 },
      );
    } finally {
      proceed.release();
      await Promise.allSettled([publication, deletion]);
    }

    expect(deletion).not.toBeNull();
    expect(await publication).not.toBeNull();
    expect(await deletion).toBe("grace_period_changed");
    expect(
      await db
        .selectFrom("iam_account_deletions")
        .select("id")
        .where("user_id", "=", target.user.identifier.value)
        .executeTakeFirst(),
    ).toBeUndefined();
    expect(
      (
        await db
          .selectFrom("iam_users")
          .select("status")
          .where("id", "=", target.user.identifier.value)
          .executeTakeFirstOrThrow()
      ).status,
    ).toBe("active");
    expect(
      await db.selectFrom("messaging_outbox").select("id").execute(),
    ).toHaveLength(beforeOutbox + 1);
  }, 30000);

  it("serializes a confirmed deletion with a concurrent publication and keeps its scheduled date", async () => {
    const administrator = await account(true);
    const target = await account();
    const configuration = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    const current = await configuration.readPublished();
    const values = structuredClone(current.values);
    values.accounts.deletionGraceDays = 30;

    const entered = barrier();
    const proceed = barrier();
    const gatedStore = new KyselyAccountDeletionAdapter(
      iamDb,
      (transaction) => ({
        append: async (events) => {
          await outbox(transaction).append(events);
          entered.release();
          await proceed.wait;
        },
      }),
    );
    const now = new Date();
    const scheduledFor = new Date(now.getTime() + 14 * 86_400_000);
    target.user.requestDeletion();
    const deletion = gatedStore.request({
      user: target.user,
      previousStatus: "active",
      requireAnotherAdministrator: false,
      id: randomUUID(),
      tokenHash: tokens.hash(randomUUID()),
      now,
      scheduledFor,
      confirmedGracePeriodDays: 14,
    });
    try {
      await entered.wait;
      let publicationFinished = false;
      const publication = configuration
        .publish({
          actorId: administrator.user.identifier.value,
          expectedVersion: current.version,
          values,
          justification: "Concurrent duration update",
          changedKeys: ["accounts.deletionGraceDays"],
        })
        .then((result) => {
          publicationFinished = true;
          return result;
        });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(publicationFinished).toBe(false);
      proceed.release();
      const [outcome, published] = await Promise.all([deletion, publication]);
      expect(outcome).toBe("saved");
      expect(published).not.toBeNull();
      expect(
        (
          await db
            .selectFrom("iam_account_deletions")
            .select("scheduled_for")
            .where("user_id", "=", target.user.identifier.value)
            .executeTakeFirstOrThrow()
        ).scheduled_for,
      ).toEqual(scheduledFor);
      expect(
        (await configuration.readPublished()).values.accounts.deletionGraceDays,
      ).toBe(30);
    } finally {
      proceed.release();
    }
  }, 30000);

  it("preserves one active administrator during concurrent deletion requests", async () => {
    const first = await account(true),
      second = await account(true),
      store = new KyselyAccountDeletionAdapter(iamDb, outbox),
      now = new Date();
    const outcomes = await Promise.all(
      [first, second].map((f) => {
        f.user.requestDeletion();
        return store.request({
          user: f.user,
          previousStatus: "active",
          requireAnotherAdministrator: true,
          id: randomUUID(),
          tokenHash: tokens.hash(randomUUID()),
          now,
          scheduledFor: new Date(now.getTime() + 86400000),
          confirmedGracePeriodDays: 14,
        });
      }),
    );
    expect(outcomes.sort()).toEqual(["last_administrator", "saved"]);
  });
  it("keeps a complete policy snapshot during publication", async () => {
    const store = new KyselySecurityConfigurationAdapter(iamDb, outbox),
      reader = new PublishedIamPolicies(store),
      before = await reader.get("standard"),
      current = await store.readPublished(),
      values = structuredClone(current.values);
    values.passwords.standardMinLength = 18;
    values.passwords.maxLength = 100;
    await store.publish({
      actorId: (await account(true)).user.identifier.value,
      expectedVersion: current.version,
      values,
      justification: "Snapshot check",
      changedKeys: ["passwords.standardMinLength", "passwords.maxLength"],
    });
    const after = await reader.get("standard");
    expect(before.minLength).toBe(15);
    expect(before.maxLength).toBe(128);
    expect(after.minLength).toBe(18);
    expect(after.maxLength).toBe(100);
  });
  it("checks token expiry after acquiring the account lock", async () => {
    const f = await account(),
      recovery = await recoveryFor(f),
      now = new Date();
    await db
      .updateTable("iam_password_recoveries")
      .set({ expires_at: new Date(now.getTime() + 50) })
      .where("user_id", "=", f.user.identifier.value)
      .execute();
    const work = vi.fn(async () => true);
    let waiting: Promise<unknown> = Promise.resolve(null);
    await db.transaction().execute(async (trx) => {
      await trx
        .selectFrom("iam_users")
        .select("id")
        .where("id", "=", f.user.identifier.value)
        .forUpdate()
        .executeTakeFirstOrThrow();
      waiting = recovery.store.withUsableToken(
        tokens.hash(recovery.input.token),
        now,
        work,
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(await waiting).toBeNull();
    expect(work).not.toHaveBeenCalled();
  });
  it("rejects replay of a TOTP counter under concurrent verification", async () => {
    const f = await account(),
      store = new KyselyMfaAdapter(iamDb, outbox),
      now = new Date(),
      counter = Math.floor(Date.now() / 30000),
      confirmationId = randomUUID(),
      sealedSecret = "sealed TOTP fixture";
    await store.beginEnrollment(
      {
        userId: f.user.identifier.value,
        sealedSecret,
        enrollmentExpiresAt: new Date(now.getTime() + 60000),
        enabledAt: null,
        lastCounter: null,
      },
      now,
    );
    await store.confirmEnrollment({
      userId: f.user.identifier.value,
      sealedSecret,
      counter: counter - 1,
      backupHashes: [tokens.hash("UNUSED")],
      confirmationId,
      now,
    });
    f.user.invalidateSessions();
    expect(await store.activate({ user: f.user, confirmationId, now })).toBe(
      true,
    );
    const outcomes = await Promise.all(
      [1, 2].map(() =>
        store.verify({
          userId: f.user.identifier.value,
          sealedSecret,
          counter,
          backupHash: tokens.hash("NOT_A_BACKUP"),
          now,
        }),
      ),
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(
      await store.verify({
        userId: f.user.identifier.value,
        sealedSecret,
        counter: counter - 5,
        backupHash: tokens.hash("NOT_A_BACKUP"),
        now,
      }),
    ).toBeNull();
  });
  it("cancels a deletion once and preserves the previous suspension", async () => {
    const f = await account(),
      store = new KyselyAccountDeletionAdapter(iamDb, outbox),
      now = new Date(),
      id = randomUUID();
    const grant = await seedDelegation(f.user);
    f.user.suspend();
    await f.users.save(f.user);
    f.user.requestDeletion();
    expect(
      await store.request({
        user: f.user,
        previousStatus: "suspended",
        requireAnotherAdministrator: false,
        id,
        tokenHash: tokens.hash(randomUUID()),
        now,
        scheduledFor: new Date(now.getTime() + 60000),
        confirmedGracePeriodDays: 14,
      }),
    ).toBe("saved");
    const roots = await Promise.all([
      f.users.findById(f.user.identifier),
      f.users.findById(f.user.identifier),
    ]);
    const outcomes = await Promise.all(
      roots.map((user) => {
        if (!user) {
          throw new Error("Missing test account");
        }
        user.cancelDeletion("suspended");
        return store.cancel({ user, requestId: id, now: new Date() });
      }),
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    const restored = await f.users.findById(f.user.identifier);
    expect(restored?.status.isSuspended()).toBe(true);
    expect(restored?.sessionVersion).toBe(2);
    await verifyDelegatedRevocation(
      f.user,
      grant,
      "account_deletion_requested",
    );
    expect(await delegatedEpoch(f.user)).toEqual({ epoch: "1" });
  });
  it("preserves real HTTP authentication and invalidates the cookie after password change", async () => {
    const f = await account(),
      app = Fastify(),
      cookie = {
        name: "sid",
        options: { path: "/", httpOnly: true, sameSite: "lax" as const },
      };
    const grant = await seedDelegation(f.user);
    try {
      app.setErrorHandler(errorHandler);
      await app.register(authPlugin, {
        resolveSession: module.iam.authentication.resolveSession,
        sessionCookieName: "sid",
      });
      await app.register(buildIamRoutes(module.iam, cookie), {
        prefix: "/v1/iam",
      });
      await app.register(
        buildSecurityRoutes(
          module.iam,
          cookie,
          createAuditRetention(new KyselyAuditRepositoryAdapter(db as never)),
          createAuditQueries({
            repository: new KyselyAuditRepositoryAdapter(db as never),
            acceptance: new AcceptAuditEntryUseCase(
              outbox(iamDb),
              new Sha256AuditPseudonymizerAdapter(),
            ),
            access: {
              resolveActor: async () => ({
                active: true,
                administrator: true,
                consultationEnabled: true,
                retentionDays: 365,
              }),
            },
          }),
        ),
        { prefix: "/v1/iam" },
      );
      const login = await app.inject({
        method: "POST",
        url: "/v1/iam/signin",
        payload: {
          login: {
            kind: "email",
            value: `${f.user.identifier.value}@example.test`,
          },
          password: "initial long account password",
        },
      });
      expect(login.statusCode).toBe(204);
      const session = login.cookies.find((item) => item.name === "sid");
      if (!session) {
        throw new Error("Missing authenticated test cookie");
      }
      const headers = { cookie: `sid=${session.value}` };
      expect(
        (await app.inject({ url: "/v1/iam/me", headers })).statusCode,
      ).toBe(200);
      const password = "a separate sufficiently long replacement passphrase";
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: "/v1/iam/me/password",
            headers,
            payload: {
              currentPassword: "initial long account password",
              password,
              passwordConfirmation: password,
            },
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await app.inject({ url: "/v1/iam/me", headers })).statusCode,
      ).toBe(401);
      const events = await db
        .selectFrom("messaging_outbox")
        .selectAll()
        .where("topic", "=", "iam.session-started")
        .where("aggregate_id", "=", f.user.identifier.value)
        .execute();
      expect(events).toHaveLength(1);
      expect(events[0]?.version).toBe(2);
      expect(JSON.stringify(events)).not.toContain(session.value);
      await verifyDelegatedRevocation(f.user, grant, "password_replaced");
    } finally {
      await app.close();
    }
  });
  it("erases delegated records and discards an export completing behind the account lock", async () => {
    const { user } = await account();
    const userId = user.identifier.value;
    const exportId = randomUUID();
    const deletionId = randomUUID();
    const exportStore = new KyselyAccountExportAdapter(iamDb, outbox);
    const released = Promise.withResolvers<undefined>();
    const erasing = Promise.withResolvers<undefined>();
    const deletionStore = new KyselyAccountDeletionAdapter(iamDb, (trx) => ({
      append: async (events) => {
        await outbox(trx).append(events);
        if (events.some(({ topic }) => topic === "account.deletion.executed")) {
          erasing.resolve(undefined);
          await released.promise;
        }
      },
    }));
    const grant = await seedDelegation(user);
    const now = new Date();
    const scheduledFor = new Date(now.getTime() + 60_000);
    await seedDelegation((await account()).user);
    const before = await exportStore.readData(userId);
    expect(before?.delegatedAuthorizations).toEqual([
      {
        applicationId: expect.any(String),
        applicationName: "Synthetic client",
        resourceId: clientResource.id,
        status: "active",
        authorizedAt: expect.any(Date),
        revokedAt: null,
        permissions: ["read"],
      },
    ]);
    expect(JSON.stringify(before?.delegatedAuthorizations)).not.toContain(
      grant,
    );
    await expect(
      exportStore.reserve(userId, exportId, now),
    ).resolves.toMatchObject({ created: true });
    user.requestDeletion();
    expect(
      await deletionStore.request({
        user,
        previousStatus: "active",
        requireAnotherAdministrator: false,
        id: deletionId,
        tokenHash: tokens.hash(randomUUID()),
        now,
        scheduledFor,
        confirmedGracePeriodDays: 14,
      }),
    ).toBe("saved");
    const erasure = deletionStore.eraseIfDue(deletionId, scheduledFor);
    try {
      await Promise.race([erasure, erasing.promise]);
      const completion = exportStore.complete(
        exportId,
        new Uint8Array([1]),
        scheduledFor,
      );
      const result = Promise.allSettled([completion]);
      await expect
        .poll(
          async () => {
            const waiting = await sql<{ waiting: boolean }>`select exists (
          select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
          and query like 'select "status" from "iam_users"%for update'
        ) as waiting`.execute(db);
            return waiting.rows[0]?.waiting;
          },
          { timeout: 2000, interval: 20 },
        )
        .toBe(true);
      released.resolve(undefined);
      expect(await erasure).toBe(userId);
      expect(await result).toEqual([{ status: "fulfilled", value: false }]);
      expect(await delegatedEpoch(user)).toBeUndefined();
      expect(await exportStore.readData(userId)).toBeNull();
      expect(
        await db
          .selectFrom("iam_delegated_grants")
          .select("id")
          .where("id", "=", grant)
          .executeTakeFirst(),
      ).toBeUndefined();
      expect(
        await db
          .selectFrom("messaging_outbox")
          .select("id")
          .where("topic", "=", "account.export.generated")
          .where("aggregate_id", "=", userId)
          .execute(),
      ).toEqual([]);
    } finally {
      released.resolve(undefined);
      await erasure;
    }
  });

  it("honors legal hold and executes final deletion idempotently", async () => {
    const f = await account(),
      store = new KyselyAccountDeletionAdapter(iamDb, outbox),
      now = new Date(),
      id = randomUUID();
    const userId = f.user.identifier.value;
    const eligibility = new KyselyDeliveryEligibilityReader(iamDb);
    expect(await eligibility.readAffectedUserDeliveryEligibility(userId)).toBe(
      "eligible",
    );
    expect(
      await eligibility.readAffectedUserDeliveryEligibility(randomUUID()),
    ).toBe("unresolved");
    expect(
      await eligibility.readAffectedUserDeliveryEligibility("invalid-id"),
    ).toBe("unresolved");
    f.user.requestDeletion();
    await store.request({
      user: f.user,
      previousStatus: "active",
      requireAnotherAdministrator: false,
      id,
      tokenHash: tokens.hash(randomUUID()),
      now,
      scheduledFor: new Date(now.getTime() - 1000),
      confirmedGracePeriodDays: 14,
    });
    await db
      .updateTable("iam_account_deletions")
      .set({ legal_hold_reason: "test hold" })
      .where("id", "=", id)
      .execute();
    expect(await store.eraseIfDue(id, new Date())).toBeNull();
    expect(await eligibility.readAffectedUserDeliveryEligibility(userId)).toBe(
      "eligible",
    );
    await db
      .updateTable("iam_account_deletions")
      .set({ legal_hold_reason: null })
      .where("id", "=", id)
      .execute();
    const failing = new KyselyAccountDeletionAdapter(iamDb, () => ({
      append: async () => {
        throw new Error("outbox unavailable");
      },
    }));
    await expect(failing.eraseIfDue(id, new Date())).rejects.toThrow(
      "outbox unavailable",
    );
    expect(await f.users.findById(f.user.identifier)).not.toBeNull();
    expect(await eligibility.readAffectedUserDeliveryEligibility(userId)).toBe(
      "eligible",
    );

    const entered = barrier(),
      proceed = barrier();
    const paused = new KyselyAccountDeletionAdapter(iamDb, (transaction) => ({
      append: async (events) => {
        await outbox(transaction).append(events);
        entered.release();
        await proceed.wait;
      },
    }));
    const erasure = paused.eraseIfDue(id, new Date());
    await Promise.race([
      entered.wait,
      erasure.then(() => {
        throw new Error("Erasure finished before the commit barrier");
      }),
    ]);
    const competingErasure = store.eraseIfDue(id, new Date());
    const pending = Promise.all([erasure, competingErasure]);
    try {
      expect(
        await eligibility.readAffectedUserDeliveryEligibility(userId),
      ).toBe("eligible");
    } finally {
      proceed.release();
      await pending;
    }
    const outcomes = await pending;
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(await f.users.findById(f.user.identifier)).toBeNull();
    expect(
      await eligibility.readAffectedUserDeliveryEligibility(
        userId.toUpperCase(),
      ),
    ).toBe("erased");
    const witnessKey = createHash("sha256")
      .update(`iam-account-erasure:v1:${userId}`)
      .digest();
    expect(
      await db
        .selectFrom("iam_account_erasure_evidence")
        .select("subject_key")
        .where("subject_key", "=", witnessKey)
        .executeTakeFirst(),
    ).toEqual({ subject_key: witnessKey });
    const events = await db
      .selectFrom("messaging_outbox")
      .selectAll()
      .where("topic", "=", "account.deletion.executed")
      .where(
        "aggregate_id",
        "=",
        createHash("sha256").update(f.user.identifier.value).digest("hex"),
      )
      .execute();
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(f.user.identifier.value);
  });

  it("fails closed when a live account and its erasure evidence coexist", async () => {
    const f = await account();
    const userId = f.user.identifier.value;
    const witnessKey = createHash("sha256")
      .update(`iam-account-erasure:v1:${userId}`)
      .digest();
    await db
      .insertInto("iam_account_erasure_evidence")
      .values({ subject_key: witnessKey })
      .execute();
    const eligibility = new KyselyDeliveryEligibilityReader(iamDb);
    expect(await eligibility.readAffectedUserDeliveryEligibility(userId)).toBe(
      "unresolved",
    );
  });
  it("fails closed when the authoritative eligibility query exceeds its deadline", async () => {
    const { user } = await account();
    const locked = barrier(),
      release = barrier();
    const transaction = db.transaction().execute(async (trx) => {
      await sql`lock table iam_users in access exclusive mode`.execute(trx);
      locked.release();
      await release.wait;
    });
    const watchdog = setTimeout(release.release, 8_000);
    try {
      await Promise.race([locked.wait, transaction]);
      const reader = new KyselyDeliveryEligibilityReader(iamDb);
      const started = Date.now();
      expect(
        await reader.readAffectedUserDeliveryEligibility(user.identifier.value),
      ).toBe("unresolved");
      expect(Date.now() - started).toBeLessThan(8_000);
    } finally {
      clearTimeout(watchdog);
      release.release();
      await transaction;
    }
  }, 15_000);
  function requiredFixture<T>(value: T | null | undefined): T {
    if (value === null || value === undefined) {
      throw new Error("Missing integration fixture");
    }
    return value;
  }
  function barrier() {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { wait, release };
  }
  it.each([
    ["change", false],
    ["recovery", false],
    ["revocation", false],
    ["change", true],
    ["recovery", true],
  ] as const)(
    "does not restore a credential after concurrent %s (MFA %s)",
    async (kind, mfa) => {
      const f = await account();
      if (mfa) {
        await db
          .insertInto("iam_mfa_settings")
          .values({
            user_id: f.user.identifier.value,
            encrypted_secret: "sealed-test-fixture",
            enrollment_expires_at: null,
            enabled_at: new Date(),
            last_totp_counter: null,
            created_at: new Date(),
            updated_at: new Date(),
          })
          .execute();
      }
      const entered = barrier(),
        resume = barrier();
      const original = Argon2PasswordHasherAdapter.prototype.verify;
      let first = true;
      const verification = vi
        .spyOn(Argon2PasswordHasherAdapter.prototype, "verify")
        .mockImplementation(async function (
          this: Argon2PasswordHasherAdapter,
          plain,
          hash,
        ) {
          const valid = await original.call(this, plain, hash);
          if (first) {
            first = false;
            entered.release();
            await resume.wait;
          }
          return valid;
        });
      const login = {
        kind: "email" as const,
        value: `${f.user.identifier.value}@example.test`,
      };
      const attempt = module.iam.authentication.signIn.execute({
        login,
        password: "initial long account password",
      });
      try {
        await entered.wait;
        if (kind === "revocation") {
          f.authenticator.revoke();
          await f.passwords.save(f.authenticator);
        } else if (kind === "change") {
          const result = await module.iam.accounts.changePassword.execute({
            userId: f.user.identifier.value,
            currentPassword: "initial long account password",
            password: "a unique long replacement passphrase for testing",
            passwordConfirmation:
              "a unique long replacement passphrase for testing",
          });
          expect(result.success).toBe(true);
        } else {
          const recovery = await recoveryFor(f);
          expect(
            (await resetUseCase(f, recovery.store).execute(recovery.input))
              .success,
          ).toBe(true);
        }
        const authoritative = await db
          .selectFrom("iam_password_authenticators")
          .selectAll()
          .where("user_id", "=", f.user.identifier.value)
          .executeTakeFirstOrThrow();
        resume.release();
        expect((await attempt).success).toBe(false);
        const after = await db
          .selectFrom("iam_password_authenticators")
          .selectAll()
          .where("user_id", "=", f.user.identifier.value)
          .executeTakeFirstOrThrow();
        expect(after.password_hash).toBe(authoritative.password_hash);
        expect(after.revoked_at).toEqual(authoritative.revoked_at);
        expect(
          (
            await module.iam.authentication.signIn.execute({
              login,
              password: "initial long account password",
            })
          ).success,
        ).toBe(false);
      } finally {
        resume.release();
        verification.mockRestore();
      }
    },
  );
  it("rejects an obsolete account version between credential bookkeeping and session issuance", async () => {
    const f = await account(),
      entered = barrier(),
      resume = barrier();
    const original =
      KyselyPasswordAuthenticatorAdapter.prototype.recordSuccessfulUse;
    const bookkeeping = vi
      .spyOn(
        KyselyPasswordAuthenticatorAdapter.prototype,
        "recordSuccessfulUse",
      )
      .mockImplementation(async function (
        this: KyselyPasswordAuthenticatorAdapter,
        credential,
        at,
      ) {
        const accepted = await original.call(this, credential, at);
        entered.release();
        await resume.wait;
        return accepted;
      });
    const attempt = module.iam.authentication.signIn.execute({
      login: {
        kind: "email",
        value: `${f.user.identifier.value}@example.test`,
      },
      password: "initial long account password",
    });
    try {
      await entered.wait;
      const recovery = await recoveryFor(f);
      expect(
        (await resetUseCase(f, recovery.store).execute(recovery.input)).success,
      ).toBe(true);
      resume.release();
      expect((await attempt).success).toBe(false);
      expect(
        await new RedisSessionAdapter(redis).findActiveForUser(
          f.user.identifier,
        ),
      ).toHaveLength(0);
    } finally {
      resume.release();
      bookkeeping.mockRestore();
    }
  });
  it.each(["issue-first", "change-first"] as const)(
    "binds recovery to the current verified identity: %s",
    async (ordering) => {
      const f = await account(),
        store = new KyselyPasswordRecoveryAdapter(iamDb, outbox);
      const identity = await f.identities.findForUser(
        f.user.identifier,
        "email",
      );
      if (!identity) {
        throw new Error("Missing recovery identity fixture");
      }
      const token = tokens.generate(),
        now = new Date();
      const issue = () =>
        store.issue({
          id: randomUUID(),
          userId: f.user.identifier.value,
          identityId: identity.identifier.value,
          email: `${f.user.identifier.value}@example.test`,
          emailFingerprint: tokens.hash(
            `${f.user.identifier.value}@example.test`,
          ),
          tokenHash: tokens.hash(token),
          now,
          expiresAt: new Date(now.getTime() + 60000),
          maximumPerHour: 5,
        });
      const change = () =>
        new KyselyIamUnitOfWorkAdapter(iamDb, outbox).executeForUser(
          f.user.identifier,
          async ({ loginIdentities }) => {
            const current = requiredFixture(
              await loginIdentities.findForUser(f.user.identifier, "email"),
            );
            const login = LoginIdentifierValueObject.create(
              "email",
              `replacement-${f.user.identifier.value}@example.test`,
            );
            if (!login.success) {
              throw new Error("Invalid fixture email");
            }
            current.replace(login.value, true);
            await loginIdentities.save(current);
          },
        );
      if (ordering === "issue-first") {
        expect(await issue()).toBe(true);
        await change();
      } else {
        await change();
        expect(await issue()).toBe(false);
      }
      expect(
        await store.withUsableToken(
          tokens.hash(token),
          new Date(),
          async () => true,
        ),
      ).toBeNull();
    },
  );
  it("refuses publication and restoration values that remove the final usable administrator", async () => {
    const actor = await account(true),
      store = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    const current = await store.readPublished();
    for (const values of [
      {
        ...structuredClone(current.values),
        accounts: {
          ...current.values.accounts,
          allowedLoginIdentifiers: ["username" as const],
        },
      },
      {
        ...structuredClone(current.values),
        authentication: {
          ...current.values.authentication,
          mfaRequiredRoles: ["admin" as const],
        },
      },
    ]) {
      expect(
        await store.publish({
          actorId: actor.user.identifier.value,
          values,
          expectedVersion: current.version,
          justification: "Unsafe access change",
          changedKeys: [],
          origin: "restoration",
          restoredFromRevisionId: current.id,
        }),
      ).toBe("last_administrator");
      expect((await store.readPublished()).id).toBe(current.id);
    }
    expect(
      await store.publish({
        actorId: actor.user.identifier.value,
        values: current.values,
        expectedVersion: current.version,
        justification: "Preserve access",
        changedKeys: [],
      }),
    ).toMatchObject({ version: current.version + 1 });
  });
  it("serializes mutual administrator suspension and rechecks actor authority", async () => {
    const a = await account(true),
      b = await account(true);
    const results = await Promise.all([
      module.iam.administration.suspendUser.execute({
        actorUserId: a.user.identifier.value,
        userId: b.user.identifier.value,
      }),
      module.iam.administration.suspendUser.execute({
        actorUserId: b.user.identifier.value,
        userId: a.user.identifier.value,
      }),
    ]);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(
      await db
        .selectFrom("iam_users")
        .select("id")
        .where("role", "=", "admin")
        .where("status", "=", "active")
        .execute(),
    ).toHaveLength(1);
  });
  it("decodes legacy published values without replacing administered settings or rewriting history", async () => {
    const store = new KyselySecurityConfigurationAdapter(iamDb, outbox),
      actor = await account(true);
    const current = await store.readPublished();
    const { allowedLoginIdentifiers: _identifiers, ...accounts } =
      current.values.accounts;
    const legacy = { ...structuredClone(current.values), accounts };
    legacy["sessions"].durationMinutes = 137;
    legacy["authentication"].mfaRequiredRoles = ["user", "user"];
    await db
      .updateTable("iam_security_config_revisions")
      .set({ values: JSON.stringify(legacy), representation_version: 1 })
      .where("id", "=", current.id)
      .execute();
    await initializeIamConfiguration(iamDb);
    const decoded = await store.readPublished();
    expect(decoded.values.accounts.allowedLoginIdentifiers).toEqual(["email"]);
    expect(decoded.values.sessions.durationMinutes).toBe(137);
    expect(decoded.values.authentication.mfaRequiredRoles).toEqual(["user"]);
    expect(
      (
        await db
          .selectFrom("iam_security_config_revisions")
          .select("values")
          .where("id", "=", current.id)
          .executeTakeFirstOrThrow()
      ).values,
    ).toEqual(legacy);
    const restored =
      await module.iam.administration.restoreConfiguration.execute({
        actorId: actor.user.identifier.value,
        revisionId: current.id,
        expectedVersion: current.version,
        justification: "Restore compatible legacy configuration",
        confirmedCritical: true,
      });
    expect(restored.success).toBe(true);
    expect((await store.readPublished()).values.sessions.durationMinutes).toBe(
      137,
    );
  });

  it("keeps registration permission, verification and password requirements from one revision", async () => {
    const actor = await account(true),
      store = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    const current = await store.readPublished(),
      original = KyselyLoginIdentityAdapter.prototype.findByLogin;
    const next = structuredClone(current.values);
    next.accounts.publicRegistration = false;
    next.accounts.emailVerification = false;
    next.passwords.standardMinLength = 50;
    next.passwords.privilegedMinLength = 60;
    let first = true;
    const lookup = vi
      .spyOn(KyselyLoginIdentityAdapter.prototype, "findByLogin")
      .mockImplementation(async function (
        this: KyselyLoginIdentityAdapter,
        login,
      ) {
        if (first) {
          first = false;
          expect(
            await store.publish({
              actorId: actor.user.identifier.value,
              expectedVersion: current.version,
              values: next,
              justification: "Concurrent publication",
              changedKeys: [],
            }),
          ).toMatchObject({ version: current.version + 1 });
        }
        return original.call(this, login);
      });
    const mail = vi
      .spyOn(NodemailerEmailSenderAdapter.prototype, "sendVerificationEmail")
      .mockResolvedValue(undefined);
    const login = {
      kind: "email" as const,
      value: `${randomUUID()}@example.test`,
    };
    try {
      const result = await module.iam.accounts.signUp.execute({
        login,
        password: "a sufficiently long registration passphrase",
        passwordConfirmation: "a sufficiently long registration passphrase",
      });
      expect(result.success).toBe(true);
      if (result.success) {
        usersCreated.push(result.value.userId);
      }
      expect(
        (
          await db
            .selectFrom("iam_login_identities")
            .select("verification_status")
            .where("normalized_value", "=", login.value)
            .executeTakeFirstOrThrow()
        ).verification_status,
      ).toBe("pending");
      expect(
        (
          await module.iam.accounts.signUp.execute({
            login: { kind: "username", value: "fresh-registration" },
            password: "short",
            passwordConfirmation: "short",
          })
        ).success,
      ).toBe(false);
    } finally {
      lookup.mockRestore();
      mail.mockRestore();
    }
  });
  it("keeps sign-in MFA and session lifetime from the revision that allowed the operation", async () => {
    const actor = await account(true),
      f = await account(),
      store = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    const current = await store.readPublished(),
      next = structuredClone(current.values);
    next.authentication.mfaRequiredRoles = ["user"];
    next.sessions.durationMinutes = 10;
    const original = Argon2PasswordHasherAdapter.prototype.verify;
    let first = true;
    const verification = vi
      .spyOn(Argon2PasswordHasherAdapter.prototype, "verify")
      .mockImplementation(async function (
        this: Argon2PasswordHasherAdapter,
        plain,
        hash,
      ) {
        const result = await original.call(this, plain, hash);
        if (first) {
          first = false;
          await store.publish({
            actorId: actor.user.identifier.value,
            expectedVersion: current.version,
            values: next,
            justification: "Concurrent authentication change",
            changedKeys: [],
          });
        }
        return result;
      });
    const input = {
      login: {
        kind: "email" as const,
        value: `${f.user.identifier.value}@example.test`,
      },
      password: "initial long account password",
    };
    try {
      const result = await module.iam.authentication.signIn.execute(input);
      expect(result.success).toBe(true);
      if (result.success && result.value.sessionExpiresAt) {
        expect(
          result.value.sessionExpiresAt.getTime() - Date.now(),
        ).toBeGreaterThan(40000 * 60000);
      }
      expect(
        await module.iam.authentication.signIn.execute(input),
      ).toMatchObject({
        success: false,
        error: { code: "mfa.enrollment_required" },
      });
    } finally {
      verification.mockRestore();
    }
  });

  it("upgrades a pre-refactor persisted configuration through the real migrations", async () => {
    const upgradeSchema = `iam_upgrade_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`create schema "${upgradeSchema}"`);
    const upgrade = new Kysely<AppDatabase>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: databaseUrl,
          options: `-c search_path=${upgradeSchema}`,
        }),
      }),
    });
    const provider = { getMigrations: async () => getAllMigrations() };
    const migrator = new Migrator({
      db: upgrade,
      provider,
      migrationTableSchema: upgradeSchema,
    });
    const { allowedLoginIdentifiers: _identifiers, ...accounts } =
      DEFAULT_SECURITY_POLICY.accounts;
    const legacy = {
      ...structuredClone(DEFAULT_SECURITY_POLICY),
      accounts,
      sessions: { userManagement: false, durationMinutes: 137 },
    };
    const id = randomUUID();
    try {
      const initial = await migrator.migrateTo(
        "006_enforce_iam_security_invariants",
      );
      if (initial.error) {
        throw initial.error;
      }
      await upgrade
        .insertInto("iam_security_config_revisions")
        .values({
          id,
          version: 1,
          status: "published",
          values: JSON.stringify(legacy),
          created_by: randomUUID(),
          created_at: new Date(),
          published_at: new Date(),
          previous_revision_id: null,
        })
        .execute();
      const legacyOwner = randomUUID(),
        legacyIdentity = randomUUID(),
        legacyRecovery = randomUUID(),
        legacyChallenge = randomUUID(),
        now = new Date();
      await upgrade
        .insertInto("iam_users")
        .values({
          id: legacyOwner,
          role: "user",
          status: "active",
          session_version: 1,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await upgrade
        .insertInto("iam_login_identities")
        .values({
          id: legacyIdentity,
          user_id: legacyOwner,
          kind: "email",
          normalized_value: "legacy-owner@example.test",
          verification_status: "verified",
          verified_at: now,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await upgrade
        .insertInto("iam_password_authenticators")
        .values({
          id: randomUUID(),
          user_id: legacyOwner,
          password_hash: "legacy-hash-fixture",
          revoked_at: null,
          last_used_at: null,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await upgrade
        .insertInto("iam_password_recoveries")
        .values({
          id: legacyRecovery,
          user_id: legacyOwner,
          token_hash: tokens.hash(randomUUID()),
          email_fingerprint: tokens.hash("legacy-owner@example.test"),
          expires_at: new Date(now.getTime() + 60000),
          consumed_at: null,
          invalidated_at: null,
          created_at: now,
        })
        .execute();
      await upgrade
        .insertInto("iam_mfa_challenges")
        .values({
          id: legacyChallenge,
          user_id: legacyOwner,
          purpose: "signin",
          attempts: 0,
          max_attempts: 5,
          expires_at: new Date(now.getTime() + 60000),
          consumed_at: null,
          created_at: now,
        })
        .execute();
      const migrated = await migrator.migrateToLatest();
      if (migrated.error) {
        throw migrated.error;
      }
      expect(
        await upgrade
          .selectFrom("iam_critical_configuration_attempts")
          .selectAll()
          .execute(),
      ).toEqual([]);
      const config = new KyselySecurityConfigurationAdapter(
        upgrade as unknown as Kysely<IamDatabase>,
        outbox,
      );
      expect(
        (
          await upgrade
            .selectFrom("iam_password_recoveries")
            .selectAll()
            .where("id", "=", legacyRecovery)
            .executeTakeFirstOrThrow()
        ).invalidated_at,
      ).toBeInstanceOf(Date);
      expect(
        (
          await upgrade
            .selectFrom("iam_mfa_challenges")
            .selectAll()
            .where("id", "=", legacyChallenge)
            .executeTakeFirstOrThrow()
        ).consumed_at,
      ).toBeInstanceOf(Date);
      expect(
        (
          await upgrade
            .selectFrom("iam_password_authenticators")
            .select("password_hash")
            .where("user_id", "=", legacyOwner)
            .executeTakeFirstOrThrow()
        ).password_hash,
      ).toBe("legacy-hash-fixture");

      await initializeIamConfiguration(
        upgrade as unknown as Kysely<IamDatabase>,
      );
      await initializeIamConfiguration(
        upgrade as unknown as Kysely<IamDatabase>,
      );
      expect(await config.readPublished()).toMatchObject({
        id,
        version: 1,
        values: {
          accounts: { allowedLoginIdentifiers: ["email"] },
          sessions: { userManagement: false, durationMinutes: 137 },
        },
      });
      expect(await config.history()).toHaveLength(1);
      expect(
        (
          await upgrade
            .selectFrom("iam_security_config_revisions")
            .select("values")
            .where("id", "=", id)
            .executeTakeFirstOrThrow()
        ).values,
      ).toEqual(legacy);
    } finally {
      await upgrade.destroy();
      await admin.query(`drop schema "${upgradeSchema}" cascade`);
    }
  });
  it("preserves administrative access during concurrent deletion and role removal", async () => {
    const a = await account(true),
      b = await account(true),
      store = new KyselyAccountDeletionAdapter(iamDb, outbox);
    a.user.requestDeletion();
    const now = new Date();
    await Promise.all([
      store.request({
        user: a.user,
        previousStatus: "active",
        requireAnotherAdministrator: true,
        id: randomUUID(),
        tokenHash: tokens.hash(randomUUID()),
        now,
        scheduledFor: new Date(now.getTime() + 86400000),
        confirmedGracePeriodDays: 14,
      }),
      module.iam.administration.assignUserRole.execute({
        actorUserId: a.user.identifier.value,
        userId: b.user.identifier.value,
        role: "user",
      }),
    ]);
    expect(
      await db
        .selectFrom("iam_users")
        .select("id")
        .where("role", "=", "admin")
        .where("status", "=", "active")
        .execute(),
    ).toHaveLength(1);
  });
  it("does not issue or consume an MFA sign-in challenge from an obsolete password generation", async () => {
    const f = await account(),
      store = new KyselyMfaAdapter(iamDb, outbox),
      now = new Date();
    await db
      .insertInto("iam_mfa_settings")
      .values({
        user_id: f.user.identifier.value,
        encrypted_secret: "sealed-test-fixture",
        enrollment_expires_at: null,
        enabled_at: now,
        last_totp_counter: null,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await db
      .insertInto("iam_mfa_backup_codes")
      .values({
        id: randomUUID(),
        user_id: f.user.identifier.value,
        code_hash: tokens.hash("GENERATIONBACKUP"),
        consumed_at: null,
        created_at: now,
      })
      .execute();
    // The challenge store validates account generation independently of any pre-lock application read.
    const challenge = await store.beginChallenge({
      id: randomUUID(),
      userId: f.user.identifier.value,
      userSessionVersion: f.user.sessionVersion,
      now,
      expiresAt: new Date(now.getTime() + 60000),
      maximumAttempts: 5,
    });
    expect(challenge).not.toBeNull();
    const recovery = await recoveryFor(f);
    expect(
      (await resetUseCase(f, recovery.store).execute(recovery.input)).success,
    ).toBe(true);
    expect(
      await store.beginChallenge({
        id: randomUUID(),
        userId: f.user.identifier.value,
        userSessionVersion: f.user.sessionVersion,
        now,
        expiresAt: new Date(now.getTime() + 60000),
        maximumAttempts: 5,
      }),
    ).toBeNull();
    expect(
      await module.iam.authentication.completeMfaSignIn.execute({
        challengeId: requiredFixture(challenge).id,
        code: "GENERATION-BACKUP",
      }),
    ).toMatchObject({
      success: false,
      error: { code: "mfa.invalid_challenge" },
    });
    expect(
      (
        await db
          .selectFrom("iam_mfa_backup_codes")
          .select("consumed_at")
          .where("user_id", "=", f.user.identifier.value)
          .executeTakeFirstOrThrow()
      ).consumed_at,
    ).toBeNull();
  });

  it("serializes publication with removal of the only administrator compatible with the proposed identities", async () => {
    const a = await account(true),
      b = await account(true),
      store = new KyselySecurityConfigurationAdapter(iamDb, outbox);
    const login = LoginIdentifierValueObject.create(
      "username",
      `admin-${randomUUID().slice(0, 16)}`,
    );
    if (!login.success) {
      throw new Error("Invalid fixture username");
    }
    await b.identities.save(
      LoginIdentityEntity.create({
        userId: b.user.identifier,
        login: login.value,
        verificationRequired: false,
      }),
    );
    const current = await store.readPublished(),
      values = structuredClone(current.values);
    values.accounts.allowedLoginIdentifiers = ["username"];
    await Promise.all([
      store.publish({
        actorId: a.user.identifier.value,
        expectedVersion: current.version,
        values,
        justification: "Concurrent access reduction",
        changedKeys: ["accounts.allowedLoginIdentifiers"],
      }),
      module.iam.administration.assignUserRole.execute({
        actorUserId: a.user.identifier.value,
        userId: b.user.identifier.value,
        role: "user",
      }),
    ]);
    const effective = await store.readPublished();
    expect(
      await db
        .selectFrom("iam_users as u")
        .innerJoin("iam_login_identities as i", "i.user_id", "u.id")
        .select("u.id")
        .where("u.role", "=", "admin")
        .where("u.status", "=", "active")
        .where("i.verification_status", "!=", "pending")
        .where(
          "i.kind",
          "in",
          effective.values.accounts.allowedLoginIdentifiers,
        )
        .execute(),
    ).not.toHaveLength(0);
  });
  it("applies confirmation, fresh proof and final-access protection to historical restoration", async () => {
    const f = await account(true),
      store = new KyselySecurityConfigurationAdapter(iamDb, outbox),
      current = await store.readPublished();
    const target = structuredClone(current.values);
    target.authentication.mfaRequiredRoles = ["admin"];
    const revisionId = randomUUID();
    await db
      .insertInto("iam_security_config_revisions")
      .values({
        id: revisionId,
        version: current.version + 100,
        status: "superseded",
        values: JSON.stringify(target),
        representation_version: 2,
        created_by: f.user.identifier.value,
        created_at: new Date(),
        published_at: new Date(),
        previous_revision_id: current.id,
      })
      .execute();
    const input = {
      actorId: f.user.identifier.value,
      revisionId,
      expectedVersion: current.version,
      justification: "Restore historical MFA rules",
      confirmedCritical: false,
    };
    expect(
      await module.iam.administration.restoreConfiguration.execute(input),
    ).toMatchObject({
      success: false,
      error: { code: "security_configuration.critical_confirmation_required" },
    });
    expect(
      await module.iam.administration.restoreConfiguration.execute({
        ...input,
        confirmedCritical: true,
      }),
    ).toMatchObject({
      success: false,
      error: { code: "authentication.unauthorized" },
    });
    const session = SessionEntity.createForUser({
      userId: f.user.identifier,
      userSessionVersion: f.user.sessionVersion,
      expiresAt: new Date(Date.now() + 60000),
    });
    await new RedisSessionAdapter(redis).saveEnforcingMaximum(session, 10);
    expect(
      await module.iam.administration.restoreConfiguration.execute({
        ...input,
        confirmedCritical: true,
        sessionId: session.identifier.value,
        password: "initial long account password",
      }),
    ).toMatchObject({
      success: false,
      error: { code: "administrator.last_active_access" },
    });
    const center = await store.readCenter();
    expect(center.published.id).toBe(current.id);
    expect(center.revisions[0]).toMatchObject({
      id: revisionId,
      status: "superseded",
    });
  });
  it("allows safe administrative alternatives and retains their comparison metadata", async () => {
    const f = await account(true),
      store = new KyselySecurityConfigurationAdapter(iamDb, outbox),
      current = await store.readPublished();
    const login = LoginIdentifierValueObject.create(
      "username",
      `safe-${randomUUID().slice(0, 16)}`,
    );
    if (!login.success) {
      throw new Error("Invalid fixture username");
    }
    await f.identities.save(
      LoginIdentityEntity.create({
        userId: f.user.identifier,
        login: login.value,
        verificationRequired: false,
      }),
    );
    await db
      .insertInto("iam_mfa_settings")
      .values({
        user_id: f.user.identifier.value,
        encrypted_secret: "sealed-test-fixture",
        enrollment_expires_at: null,
        enabled_at: new Date(),
        last_totp_counter: null,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .execute();
    await db
      .insertInto("iam_mfa_backup_codes")
      .values({
        id: randomUUID(),
        user_id: f.user.identifier.value,
        code_hash: tokens.hash("SAFEADMINBACKUP"),
        consumed_at: null,
        created_at: new Date(),
      })
      .execute();
    const values = structuredClone(current.values);
    values.accounts.allowedLoginIdentifiers = ["username"];
    values.authentication.mfaRequiredRoles = ["admin"];
    const published = await store.publish({
      actorId: f.user.identifier.value,
      expectedVersion: current.version,
      values,
      justification: "Retain an enrolled username administrator",
      changedKeys: [],
    });
    expect(published).toMatchObject({
      version: current.version + 1,
      createdBy: f.user.identifier.value,
      justification: "Retain an enrolled username administrator",
      origin: "administration",
      changes: expect.arrayContaining([
        expect.objectContaining({
          key: "authentication.mfaRequiredRoles",
          before: [],
          after: ["admin"],
        }),
      ]),
    });
    expect((await store.readCenter()).published.values).toEqual(values);
    const attempt = await module.iam.authentication.signIn.execute({
      login: { kind: "username", value: login.value.value },
      password: "initial long account password",
    });
    if (!attempt.success || !("challengeId" in attempt.value)) {
      throw new Error("Expected protected administrator sign-in");
    }
    const completed = await module.iam.authentication.completeMfaSignIn.execute(
      {
        challengeId: attempt.value.challengeId,
        code: "SAFE-ADMIN-BACKUP",
      },
    );
    expect(completed.success).toBe(true);
    if (completed.success) {
      expect(
        (
          await module.iam.authentication.resolveSession.execute({
            sessionId: completed.value.sessionId,
          })
        ).success,
      ).toBe(true);
    }
  });
});
