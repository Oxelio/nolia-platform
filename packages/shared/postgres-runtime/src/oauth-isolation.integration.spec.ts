import { randomUUID } from "node:crypto";

import {
  type IamDatabase,
  initializeIamConfiguration,
  KyselyDelegatedAuthorizationAdapter,
} from "@architecture/iam-persistence-kysely";
import {
  type AccessTokenClaims,
  createAccessTokenCodec,
  createAccessTokenResolver,
  createOAuthCredentialCodec,
  KyselyAccessTokenStore,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import { sql } from "kysely";
import { Migrator } from "kysely/migration";
import { expect, it } from "vitest";

import { createPostgresDatabase, type RuntimeDatabase } from "./database.js";
import { getAllMigrations } from "./migration-inventory.js";
import { prepareDatabase, type RuntimeLogin } from "./preparation.js";
import { verifyRuntimeDatabase } from "./runtime-preflight.js";

const integrationUrl = process.env["IAM_INTEGRATION_DATABASE_URL"];
const beforeOAuthIsolation = "014_add_iam_critical_client_attempts";
const postgresDenied = { code: "42501" };
const audience = "https://issuer.example.test/mcp";

// Recreate the historical on-disk encoding only within the disposable fixture.
const legacyCodec = createOAuthCredentialCodec(
  [Buffer.alloc(32, 3)],
  "oauth artifact encryption v1",
);

it.skipIf(!integrationUrl)(
  "guards populated OAuth cutover and isolates the restricted runtimes",
  async () => {
    const adminUrl = new URL(integrationUrl ?? "");
    if (adminUrl.pathname !== "/iam_refactor_test") {
      throw new Error("Expected disposable integration database");
    }
    const suffix = randomUUID().replaceAll("-", "");
    const database = `iam_refactor_test_${suffix}`;
    const databaseUrl = new URL(database, adminUrl);
    const logins = {
      api: { user: `api_${suffix}`, password: randomUUID() },
      oauth: { user: `oauth_${suffix}`, password: randomUUID() },
      mcpGateway: { user: `mcp_gateway_${suffix}`, password: randomUUID() },
      worker: { user: `worker_${suffix}`, password: randomUUID() },
    };
    const admin = createPostgresDatabase({ connectionString: adminUrl.href });
    const owner = createPostgresDatabase({
      connectionString: databaseUrl.href,
    });
    function runtime(login: RuntimeLogin) {
      const url = new URL(databaseUrl);
      url.username = login.user;
      url.password = login.password;
      return createPostgresDatabase({ connectionString: url.href });
    }
    const api = runtime(logins.api);
    const oauth = runtime(logins.oauth);
    const gateway = runtime(logins.mcpGateway);
    const worker = runtime(logins.worker);
    try {
      await sql`create database ${sql.id(database)}`.execute(admin);
      // Target the real historical schema, even as later migrations are added.
      const migrator = new Migrator({
        db: owner,
        provider: { getMigrations: () => Promise.resolve(getAllMigrations()) },
      });
      const baseline = await migrator.migrateTo(beforeOAuthIsolation);
      expect(baseline.error).toBeUndefined();
      await initializeIamConfiguration(owner.$pickTables<keyof IamDatabase>());
      const fixture = await seedLegacyState(owner);
      const businessBefore = await businessState(owner);
      await expectLegacyCredential(owner, fixture);

      await expect(prepareDatabase(owner, logins)).rejects.toThrow(
        "Database migration failed",
      );
      await expectLegacyCredential(owner, fixture);
      expect(await businessState(owner)).toEqual(businessBefore);
      expect(await protocolCounts(owner)).toEqual([1, 1, 1]);
      const accessTable = await sql<{ name: string | null }>`
        select to_regclass('public.iam_oauth_access_tokens')::text as name
      `.execute(owner);
      expect(accessTable.rows).toEqual([{ name: null }]);

      // Force DDL to fail after the authorized deletes. The prior storage must
      // remain usable after the migration transaction rolls back.
      await owner.schema
        .createTable("iam_oauth_access_tokens")
        .addColumn("fixture", "integer")
        .execute();
      await expect(
        prepareDatabase(owner, logins, { allowOAuthProtocolReset: true }),
      ).rejects.toThrow("Database migration failed");
      await expectLegacyCredential(owner, fixture);
      expect(await protocolCounts(owner)).toEqual([1, 1, 1]);
      expect(await businessState(owner)).toEqual(businessBefore);
      await owner.schema.dropTable("iam_oauth_access_tokens").execute();

      await prepareDatabase(owner, logins, { allowOAuthProtocolReset: true });
      await prepareDatabase(owner, logins);
      expect(await businessState(owner)).toEqual(businessBefore);
      expect(await protocolCounts(owner)).toEqual([0, 0, 0]);
      await verifyRuntimeDatabase(api, "api", logins.api.user);
      await verifyRuntimeDatabase(worker, "worker", logins.worker.user);
      await verifyRuntimeDatabase(oauth, "oauth", logins.oauth.user);
      await verifyRuntimeDatabase(
        gateway,
        "mcpGateway",
        logins.mcpGateway.user,
      );
      await expect(
        verifyRuntimeDatabase(oauth, "api", logins.oauth.user),
      ).rejects.toThrow("runtime_privileges");

      for (const statement of [
        sql`select id from iam_oauth_artifacts`,
        sql`select id from iam_oauth_pending`,
        sql`select id from iam_oauth_families`,
        sql`select id from iam_oauth_access_tokens`,
        sql`update iam_oauth_families set revoked = true`,
        sql`delete from iam_oauth_access_tokens`,
      ]) {
        await expect(statement.execute(api)).rejects.toMatchObject(
          postgresDenied,
        );
      }
      for (const statement of [
        sql`select id from iam_password_authenticators`,
        sql`select user_id from iam_mfa_settings`,
        sql`update iam_users set status = 'active'`,
        sql`update iam_delegated_grants set revoked_at = clock_timestamp()`,
        sql`update iam_delegated_clients set enabled = false`,
        sql`create table public.forbidden_by_oauth (id integer)`,
      ]) {
        await expect(statement.execute(oauth)).rejects.toMatchObject(
          postgresDenied,
        );
      }
      await expect(
        sql`select id from iam_oauth_access_tokens`.execute(worker),
      ).rejects.toMatchObject(postgresDenied);

      const writer = new KyselyDelegatedAuthorizationAdapter(
        oauth.$pickTables<keyof IamDatabase>(),
        (db) =>
          new KyselyOutboxWriterAdapter(
            db
              .$extendTables<{
                messaging_outbox: MessagingDatabase["messaging_outbox"];
              }>()
              .$pickTables<keyof MessagingDatabase>(),
          ),
      );
      await owner.transaction().execute(async (transaction) => {
        await transaction
          .selectFrom("iam_users")
          .select("id")
          .where("id", "=", fixture.accountId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        await expect(
          writer.write(fixture.accountId, () => Promise.resolve()),
        ).rejects.toMatchObject({ code: "55P03" });
      });
      await writer.write(fixture.accountId, async (bound) => {
        const grant = await bound.grant(fixture.accountId, fixture.grantId);
        expect(grant).toBeDefined();
        if (!grant) {
          throw new Error("Expected fixture grant");
        }
        await bound.saveGrant(grant.extend(["write"]), {
          created: false,
          addedPermissions: ["write"],
        });
      });

      const { token, index, expiry, resolve } = await exerciseAccessTokens(
        gateway,
        oauth,
        fixture,
      );
      await expect(resolve(token)).resolves.toEqual({
        credential: fixture.authority,
        scope: ["read"],
      });
      await expect(resolve(fixture.legacyToken)).resolves.toBeUndefined();
      expect(
        await owner.selectFrom("iam_oauth_families").select("id").execute(),
      ).toEqual([{ id: fixture.familyId }]);

      // A down migration must also fail once new credentials and facts exist.
      const liveBusiness = await businessState(owner);
      // Go back across OAuth isolation, not only the newest migration.
      const rollback = await migrator.migrateTo(beforeOAuthIsolation);
      expect(rollback.error).toEqual(
        new Error(
          "OAuth credential storage requires controlled recovery or a forward migration",
        ),
      );
      await verifyRuntimeDatabase(api, "api", logins.api.user);
      expect(await businessState(owner)).toEqual(liveBusiness);
      await expect(resolve(token)).resolves.toEqual({
        credential: fixture.authority,
        scope: ["read"],
      });
      await expect(resolve(fixture.legacyToken)).resolves.toBeUndefined();
      await expect(
        oauth
          .insertInto("iam_oauth_artifacts")
          .values({
            model: "AccessToken",
            id: index,
            account_id: fixture.accountId,
            family_id: fixture.familyId,
            payload: Buffer.from("synthetic private data"),
            expires_at: expiry,
          })
          .execute(),
      ).rejects.toMatchObject({ code: "23514" });

      await oauth
        .insertInto("iam_oauth_artifacts")
        .values({
          model: "RefreshToken",
          id: index,
          account_id: fixture.accountId,
          family_id: fixture.familyId,
          payload: Buffer.from("synthetic private data"),
          expires_at: expiry,
        })
        .execute();
      await oauth
        .$pickTables<keyof IamDatabase>()
        .transaction()
        .execute(async (tx) =>
          new KyselyAccessTokenStore(tx).destroyAccessToken([index]),
        );
      await expect(resolve(token)).resolves.toBeUndefined();
      expect(await protocolCounts(owner)).toEqual([1, 1, 0]);

      await exerciseAccessTokens(api, oauth, fixture);
      await oauth
        .updateTable("iam_oauth_families")
        .set({ revoked: true })
        .where("id", "=", fixture.familyId)
        .execute();
      await expect(resolve(token)).resolves.toBeUndefined();
      await api
        .deleteFrom("iam_users")
        .where("id", "=", fixture.accountId)
        .execute();
      expect(await protocolCounts(owner)).toEqual([0, 0, 0]);
      await expect(resolve(token)).resolves.toBeUndefined();
      expect(
        await owner.selectFrom("iam_delegated_clients").select("id").execute(),
      ).toEqual([{ id: fixture.clientId }]);
    } finally {
      await Promise.all([
        api.destroy(),
        oauth.destroy(),
        gateway.destroy(),
        worker.destroy(),
        owner.destroy(),
      ]);
      try {
        await sql`drop database if exists ${sql.id(database)}`.execute(admin);
        await sql`drop role if exists ${sql.id(logins.api.user)}, ${sql.id(logins.oauth.user)}, ${sql.id(logins.worker.user)}, ${sql.id(logins.mcpGateway.user)}`.execute(
          admin,
        );
      } finally {
        await admin.destroy();
      }
    }
  },
  45_000,
);

type TestDatabase = ReturnType<typeof createPostgresDatabase>;

async function seedLegacyState(owner: TestDatabase) {
  const accountId = randomUUID();
  const clientId = randomUUID();
  const grantId = randomUUID();
  const familyId = randomUUID();
  const legacyFamilyId = randomUUID();
  const legacyToken = "synthetic-legacy-opaque-token";
  const resourceId = "test-resource";
  const publicClientId = "synthetic-client";
  const entitlements = [{ code: "read", generation: randomUUID() }];
  const authority = { accountId, clientId, grantId, resourceId, entitlements };
  const at = new Date();
  const expiry = new Date(Date.now() + 300_000);
  await owner
    .insertInto("iam_users")
    .values({
      id: accountId,
      role: "user",
      status: "active",
      session_version: 1,
      created_at: at,
      updated_at: at,
    })
    .execute();
  await owner
    .insertInto("iam_delegated_clients")
    .values({
      id: clientId,
      public_id: publicClientId,
      display_name: "Synthetic client",
      redirect_uris: ["https://client.example.test/callback"],
      enabled: true,
      revision: 1,
      policies: JSON.stringify([
        { resourceId, required: ["read"], optional: ["write"] },
      ]),
    })
    .execute();
  await owner
    .insertInto("iam_delegated_grants")
    .values([
      {
        id: grantId,
        account_id: accountId,
        client_id: clientId,
        resource_id: resourceId,
        permissions: JSON.stringify(entitlements),
        authorized_at: at,
      },
      {
        id: randomUUID(),
        account_id: accountId,
        client_id: clientId,
        resource_id: resourceId,
        permissions: JSON.stringify([
          { code: "read", generation: randomUUID() },
        ]),
        authorized_at: new Date(at.getTime() - 1000),
        revoked_at: at,
      },
    ])
    .execute();
  await owner
    .insertInto("iam_delegated_account_epochs")
    .values({
      account_id: accountId,
      epoch: "2",
    })
    .execute();
  await owner
    .insertInto("iam_delegated_tuple_epochs")
    .values({
      account_id: accountId,
      client_id: clientId,
      resource_id: resourceId,
      epoch: "3",
    })
    .execute();
  const family = {
    id: familyId,
    account_id: accountId,
    client_id: clientId,
    grant_id: grantId,
    authority: JSON.stringify(authority),
    expires_at: expiry,
  };
  await owner
    .insertInto("iam_oauth_families")
    .values({ ...family, id: legacyFamilyId })
    .execute();
  const legacyIndex = legacyCodec.index("AccessToken", legacyToken);
  const legacyPayload = {
    kind: "AccessToken",
    accountId,
    grantId: legacyFamilyId,
    clientId: publicClientId,
    aud: audience,
    scope: "read",
    iat: Math.floor(at.getTime() / 1000),
    exp: Math.floor(expiry.getTime() / 1000),
  };
  await owner
    .insertInto("iam_oauth_artifacts")
    .values({
      id: legacyIndex,
      model: "AccessToken",
      account_id: accountId,
      family_id: legacyFamilyId,
      payload: legacyCodec.seal(legacyPayload, legacyIndex),
      expires_at: expiry,
    })
    .execute();
  await owner
    .insertInto("iam_oauth_pending")
    .values({
      id: "synthetic-old-consent",
      client_id: clientId,
      client_revision: 1,
      account_id: accountId,
      expires_at: expiry,
    })
    .execute();
  const eventId = randomUUID();
  await new KyselyOutboxWriterAdapter(
    owner.$pickTables<keyof MessagingDatabase>(),
  ).append([
    {
      eventId,
      topic: "fixture",
      version: 1,
      aggregateId: accountId,
      occurredAt: at,
      payload: {},
      context: {},
    },
  ]);
  await owner
    .updateTable("messaging_outbox")
    .set({
      status: "processing",
      attempts: 1,
      claimed_at: at,
      claim_token: randomUUID(),
    })
    .where("id", "=", eventId)
    .execute();
  await owner
    .insertInto("audit_events")
    .values({
      id: randomUUID(),
      type: "fixture.unrelated",
      occurred_at: at,
      result: "success",
      actor_type: "system",
      metadata: "{}",
      expires_at: expiry,
      legal_hold: false,
    })
    .execute();
  await owner
    .insertInto("notification_preferences")
    .values({
      user_id: accountId,
      channel: "email",
      enabled: false,
      updated_at: at,
    })
    .execute();
  return {
    accountId,
    clientId,
    grantId,
    resourceId,
    authority,
    publicClientId,
    familyId,
    family,
    legacyToken,
    legacyPayload,
  };
}

async function expectLegacyCredential(
  owner: TestDatabase,
  fixture: Awaited<ReturnType<typeof seedLegacyState>>,
) {
  const now = new Date();
  const row = await owner
    .selectFrom("iam_oauth_artifacts as token")
    .innerJoin("iam_oauth_families as family", "family.id", "token.family_id")
    .select([
      "token.id",
      "token.account_id",
      "token.payload",
      "family.authority",
    ])
    .where("token.model", "=", "AccessToken")
    .where(
      "token.id",
      "in",
      legacyCodec.lookup("AccessToken", fixture.legacyToken),
    )
    .where("token.expires_at", ">", now)
    .where("family.expires_at", ">", now)
    .where("family.revoked", "=", false)
    .executeTakeFirstOrThrow();
  const payload = legacyCodec.open<typeof fixture.legacyPayload>(
    row.payload,
    row.id,
  );
  expect(payload).toEqual(fixture.legacyPayload);
  expect(payload.exp * 1000).toBeGreaterThan(now.getTime());
  expect(row.account_id).toBe(fixture.accountId);
  expect(row.authority).toEqual(fixture.authority);
  expect(row.payload.includes(Buffer.from(fixture.legacyToken))).toBe(false);
  const authority = new KyselyDelegatedAuthorizationAdapter(
    owner.$pickTables<keyof IamDatabase>(),
  );
  const grant = await authority.read((reader) =>
    reader.grant(fixture.accountId, fixture.grantId),
  );
  expect(grant?.state).toMatchObject({
    revokedAt: null,
    permissions: fixture.authority.entitlements,
  });
}

function businessState(owner: TestDatabase) {
  const tables = [
    "iam_users",
    "iam_delegated_clients",
    "iam_delegated_grants",
    "iam_delegated_account_epochs",
    "iam_delegated_tuple_epochs",
    "iam_security_config_revisions",
    "messaging_outbox",
    "audit_events",
    "notification_preferences",
  ] satisfies (keyof RuntimeDatabase)[];
  return Promise.all(
    tables.map(async (table) => {
      const rows = await owner.selectFrom(table).selectAll().execute();
      return rows.map((row) => JSON.stringify(row)).sort();
    }),
  );
}

async function protocolCounts(owner: TestDatabase) {
  return Promise.all([
    owner.selectFrom("iam_oauth_families").select("id").execute(),
    owner.selectFrom("iam_oauth_artifacts").select("id").execute(),
    owner.selectFrom("iam_oauth_pending").select("id").execute(),
  ]).then((rows) => rows.map((entries) => entries.length));
}

async function exerciseAccessTokens(
  gateway: TestDatabase,
  oauth: TestDatabase,
  fixture: Awaited<ReturnType<typeof seedLegacyState>>,
) {
  const token = "synthetic-access-token";
  const previous = createAccessTokenCodec([Buffer.alloc(32, 1)]);
  const rotating = createAccessTokenCodec([
    Buffer.alloc(32, 2),
    Buffer.alloc(32, 1),
  ]);
  const index = previous.index(token);
  const now = Math.floor(Date.now() / 1000);
  const claims: AccessTokenClaims = {
    familyId: fixture.familyId,
    accountId: fixture.accountId,
    publicClientId: fixture.publicClientId,
    audience,
    scope: "read",
    issuedAt: now,
    expiresAt: now + 60,
  };
  const expiry = new Date(claims.expiresAt * 1000);
  await oauth
    .insertInto("iam_oauth_families")
    .values(fixture.family)
    .onConflict((conflict) => conflict.column("id").doNothing())
    .execute();
  await oauth
    .$pickTables<keyof IamDatabase>()
    .transaction()
    .execute(async (tx) => {
      const store = new KyselyAccessTokenStore(tx);
      await store.saveAccessToken({
        index,
        accountId: fixture.accountId,
        familyId: fixture.familyId,
        payload: previous.seal(claims, index),
        expiresAt: expiry,
      });
      const expiredIndex = previous.index("synthetic-expired");
      await store.saveAccessToken({
        index: expiredIndex,
        accountId: fixture.accountId,
        familyId: fixture.familyId,
        payload: previous.seal(claims, expiredIndex),
        expiresAt: new Date(0),
      });
      expect(
        await store.findAccessToken([expiredIndex], new Date()),
      ).toBeUndefined();
      await store.purgeExpiredAccessTokens(new Date(), 10);
    });
  const store = new KyselyDelegatedAuthorizationAdapter(
    gateway.$pickTables<keyof IamDatabase>(),
  );
  const resolve = (bearer: string) =>
    store.boundedTransaction("shared", performance.now() + 6_000, (tx) =>
      createAccessTokenResolver(new KyselyAccessTokenStore(tx), rotating, [
        { id: fixture.resourceId, uri: claims.audience },
      ])(bearer),
    );
  return { token, index, expiry, resolve };
}
