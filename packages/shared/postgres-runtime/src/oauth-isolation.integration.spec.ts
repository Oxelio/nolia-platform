import { randomUUID } from "node:crypto";

import {
  type IamDatabase,
  KyselyDelegatedAuthorizationAdapter,
} from "@architecture/iam-persistence-kysely";
import {
  type AccessTokenClaims,
  createAccessTokenCodec,
  createAccessTokenResolver,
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
import {
  migrateDatabase,
  prepareDatabase,
  type RuntimeLogin,
} from "./preparation.js";
import { verifyRuntimeDatabase } from "./runtime-preflight.js";

const integrationUrl = process.env["IAM_INTEGRATION_DATABASE_URL"];
const migration = "015_isolate_iam_oauth_access_tokens";
const postgresDenied = { code: "42501" };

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
    const worker = runtime(logins.worker);
    try {
      await sql`create database ${sql.id(database)}`.execute(admin);
      const { [migration]: transition, ...inventory } = getAllMigrations();
      expect(transition).toBeDefined();
      const baseline = await new Migrator({
        db: owner,
        provider: { getMigrations: () => Promise.resolve(inventory) },
      }).migrateToLatest();
      expect(baseline.error).toBeUndefined();
      const fixture = await seedLegacyState(owner);

      await expect(prepareDatabase(owner, logins)).rejects.toThrow();
      expect(await protocolCounts(owner)).toEqual([1, 1, 1]);
      const accessTable = await sql<{ name: string | null }>`
        select to_regclass('public.iam_oauth_access_tokens')::text as name
      `.execute(owner);
      expect(accessTable.rows).toEqual([{ name: null }]);

      const businessBefore = await businessState(owner);
      await prepareDatabase(owner, logins, { allowOAuthProtocolReset: true });
      await prepareDatabase(owner, logins);
      await expect(migrateDatabase(owner, "down")).rejects.toThrow(
        "Database migration failed",
      );
      expect(await businessState(owner)).toEqual(businessBefore);
      expect(await protocolCounts(owner)).toEqual([0, 0, 0]);
      await verifyRuntimeDatabase(api, "api", logins.api.user);
      await verifyRuntimeDatabase(worker, "worker", logins.worker.user);
      await verifyRuntimeDatabase(oauth, "oauth", logins.oauth.user);
      await expect(
        verifyRuntimeDatabase(oauth, "api", logins.oauth.user),
      ).rejects.toThrow("runtime_privileges");

      for (const statement of [
        sql`select id from iam_oauth_artifacts`,
        sql`select id from iam_oauth_pending`,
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
        api,
        oauth,
        fixture,
      );
      await expect(resolve(token)).resolves.toEqual({
        credential: fixture.authority,
        scope: ["read"],
      });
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
        worker.destroy(),
        owner.destroy(),
      ]);
      try {
        await sql`drop database if exists ${sql.id(database)}`.execute(admin);
        await sql`drop role if exists ${sql.id(logins.api.user)}, ${sql.id(logins.oauth.user)}, ${sql.id(logins.worker.user)}`.execute(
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
      policies: JSON.stringify([]),
    })
    .execute();
  await owner
    .insertInto("iam_delegated_grants")
    .values({
      id: grantId,
      account_id: accountId,
      client_id: clientId,
      resource_id: resourceId,
      permissions: JSON.stringify(entitlements),
      authorized_at: at,
    })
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
  await owner.insertInto("iam_oauth_families").values(family).execute();
  await owner
    .insertInto("iam_oauth_artifacts")
    .values({
      id: "synthetic-old-data",
      model: "AccessToken",
      account_id: accountId,
      family_id: familyId,
      payload: Buffer.from("synthetic old bytes"),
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
  await new KyselyOutboxWriterAdapter(
    owner.$pickTables<keyof MessagingDatabase>(),
  ).append([
    {
      eventId: randomUUID(),
      topic: "fixture",
      version: 1,
      aggregateId: accountId,
      occurredAt: at,
      payload: {},
      context: {},
    },
  ]);
  return {
    accountId,
    clientId,
    grantId,
    resourceId,
    authority,
    publicClientId,
    familyId,
    family,
  };
}

function businessState(owner: TestDatabase) {
  const tables = [
    "iam_users",
    "iam_delegated_clients",
    "iam_delegated_grants",
    "iam_delegated_account_epochs",
    "iam_delegated_tuple_epochs",
    "messaging_outbox",
  ] satisfies (keyof RuntimeDatabase)[];
  return Promise.all(
    tables.map((table) => owner.selectFrom(table).selectAll().execute()),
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
  api: TestDatabase,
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
    audience: "https://issuer.example.test/mcp",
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
  const resolve = (bearer: string) =>
    api
      .$pickTables<keyof IamDatabase>()
      .transaction()
      .setAccessMode("read only")
      .execute((tx) =>
        createAccessTokenResolver(new KyselyAccessTokenStore(tx), rotating, [
          { id: fixture.resourceId, uri: claims.audience },
        ])(bearer),
      );
  return { token, index, expiry, resolve };
}
