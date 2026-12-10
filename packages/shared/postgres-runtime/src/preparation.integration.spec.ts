import { randomUUID } from "node:crypto";

import {
  type AuditDatabase,
  KyselyAuditRepositoryAdapter,
} from "@architecture/audit-persistence-kysely";
import {
  type IamDatabase,
  KyselyAccountRecipientReader,
  KyselyAccountSummaryReader,
  KyselyDeliveryEligibilityReader,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import {
  KyselyOutboxRepositoryAdapter,
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import {
  KyselyNotificationPreferenceRepositoryAdapter,
  type NotificationDatabase,
} from "@architecture/notifications-persistence-kysely";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import { expect, it } from "vitest";

import { createPostgresDatabase, type RuntimeDatabase } from "./database.js";
import { getAllMigrations } from "./migration-inventory.js";
import {
  assertRuntimeRolesProvisionable,
  prepareDatabase,
  type RuntimeLogin,
} from "./preparation.js";
import { verifyRuntimeDatabase } from "./runtime-preflight.js";

const integrationUrl = process.env["IAM_INTEGRATION_DATABASE_URL"];

it("keeps all four context migration inventories in the same provider", () => {
  const identities = Object.keys(getAllMigrations());
  for (const context of ["iam", "audit", "messaging", "notification"]) {
    expect(identities.some((name) => name.includes(context))).toBe(true);
  }
});

it.skipIf(!integrationUrl)(
  "preserves prepared state and enforces actual runtime credentials",
  async () => {
    const adminUrl = new URL(integrationUrl ?? "");
    if (!adminUrl.pathname.startsWith("/iam_refactor_test")) {
      throw new Error("Expected disposable integration database");
    }
    const suffix = randomUUID().replaceAll("-", "");
    const database = `iam_refactor_test_${suffix}`;
    const api = { user: `api_${suffix}`, password: randomUUID() };
    const worker = {
      user: `worker_${suffix}`,
      password: `a\u0301\u00a0'\\\u00ad\u200b${randomUUID()}`,
    };
    const oauth = { user: `oauth_${suffix}`, password: randomUUID() };
    const mcpGateway = {
      user: `mcp_gateway_${suffix}`,
      password: randomUUID(),
    };
    const logins = { api, worker, oauth, mcpGateway };
    const admin = createPostgresDatabase({
      connectionString: adminUrl.href,
      max: 1,
    });
    const testUrl = new URL(adminUrl);
    testUrl.pathname = "/" + database;
    const ownerStatements: string[] = [];
    const owner = new Kysely<RuntimeDatabase>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: testUrl.href,
          max: 1,
          options: "-c search_path=public",
        }),
      }),
      log: ({ query }) => {
        ownerStatements.push(query.sql);
      },
    });
    function runtime(login: RuntimeLogin) {
      const url = new URL(testUrl);
      url.username = login.user;
      url.password = login.password;
      return createPostgresDatabase({ connectionString: url.href, max: 1 });
    }
    const apiDb = runtime(api);
    const workerDb = runtime(worker);
    const oauthDb = runtime(oauth);
    const gatewayDb = runtime(mcpGateway);
    try {
      await sql`create database ${sql.id(database)}`.execute(admin);
      await expect(
        verifyRuntimeDatabase(owner, "api", api.user),
      ).rejects.toThrow("runtime_identity");
      await prepareDatabase(owner, logins);
      const passwordStatements = ownerStatements.filter((statement) =>
        /alter role .* password /i.test(statement),
      );
      expect(passwordStatements).toHaveLength(4);
      expect(
        passwordStatements.every(
          (statement) =>
            statement.includes("SCRAM-SHA-256$") &&
            !statement.includes(api.password) &&
            !statement.includes(oauth.password) &&
            !statement.includes(mcpGateway.password) &&
            !statement.includes(worker.password.slice(-36)),
        ),
      ).toBe(true);
      await verifyRuntimeDatabase(apiDb, "api", api.user);
      await verifyRuntimeDatabase(workerDb, "worker", worker.user);
      await verifyRuntimeDatabase(oauthDb, "oauth", oauth.user);
      await verifyRuntimeDatabase(gatewayDb, "mcpGateway", mcpGateway.user);
      await sql`alter role ${sql.id(worker.user)} createrole`.execute(owner);
      await expect(
        assertRuntimeRolesProvisionable(owner, logins),
      ).rejects.toThrow("runtime_identity");
      await sql`alter role ${sql.id(worker.user)} nocreaterole`.execute(owner);
      await expect(
        verifyRuntimeDatabase(workerDb, "api", worker.user),
      ).rejects.toThrow("runtime_privileges");

      const published = new KyselyPublishedConfigurationReader(
        owner.$pickTables<keyof IamDatabase>(),
      );
      const initial = await published.readPublished();
      const eventId = randomUUID();
      await new KyselyOutboxWriterAdapter(
        apiDb.$pickTables<keyof MessagingDatabase>(),
      ).append([
        {
          eventId,
          topic: "fixture",
          version: 1,
          aggregateId: randomUUID(),
          occurredAt: new Date(),
          payload: {},
          context: {},
        },
      ]);
      const consumer = new KyselyOutboxRepositoryAdapter(
        workerDb.$pickTables<keyof MessagingDatabase>(),
      );
      const claim = await consumer.claim();
      expect(claim?.message.identifier.value).toBe(eventId);
      await prepareDatabase(owner, logins);
      expect(await published.readPublished()).toEqual(initial);
      const persisted = await owner
        .selectFrom("messaging_outbox")
        .selectAll()
        .executeTakeFirstOrThrow();
      expect(persisted).toMatchObject({
        id: eventId,
        attempts: 1,
        status: "processing",
        claim_token: claim?.claimToken,
      });
      if (!claim) {
        throw new Error("Missing Outbox claim");
      }
      claim.message.markPublished();
      expect(await consumer.finalize(claim)).toBe(true);
      await verifyGatewayQueries(owner, gatewayDb);

      const workerIam = workerDb.$pickTables<keyof IamDatabase>();
      const recipient = randomUUID();
      expect(
        await new KyselyAccountRecipientReader(workerIam).findRecipientContact(
          recipient,
        ),
      ).toBeNull();
      expect(
        await new KyselyDeliveryEligibilityReader(
          workerIam,
        ).readAffectedUserDeliveryEligibility(recipient),
      ).toBe("unresolved");
      const workerAudit = new KyselyAuditRepositoryAdapter(
        workerDb.$pickTables<keyof AuditDatabase>(),
      );
      await workerAudit.append({
        id: randomUUID(),
        type: "fixture.event",
        result: "success",
        context: { actorType: "system" },
        actorReference: "fixture-reference",
        subjectReference: null,
        retentionDays: 30,
      });
      expect(
        await owner
          .selectFrom("audit_events")
          .select("type")
          .executeTakeFirstOrThrow(),
      ).toEqual({ type: "fixture.event" });
      const apiAudit = new KyselyAuditRepositoryAdapter(
        apiDb.$pickTables<keyof AuditDatabase>(),
      );
      expect(
        await apiAudit.purgeExpired(new Date(Date.now() + 40 * 86_400_000)),
      ).toBe(1);

      const insufficientPrivilege = { code: "42501" };
      await expect(
        workerDb
          .selectFrom("iam_password_authenticators")
          .select("password_hash")
          .execute(),
      ).rejects.toMatchObject(insufficientPrivilege);
      await expect(
        workerDb.updateTable("iam_users").set({ status: "active" }).execute(),
      ).rejects.toMatchObject(insufficientPrivilege);
      await expect(
        workerDb.updateTable("notifications").set({ read_at: null }).execute(),
      ).rejects.toMatchObject(insufficientPrivilege);
      await expect(
        apiDb
          .updateTable("messaging_outbox")
          .set({ status: "processing" })
          .execute(),
      ).rejects.toMatchObject(insufficientPrivilege);
      await expect(
        apiDb.selectFrom("notification_deliveries").select("id").execute(),
      ).rejects.toMatchObject(insufficientPrivilege);
      await expect(
        sql`create temp table forbidden (id integer)`.execute(workerDb),
      ).rejects.toMatchObject(insufficientPrivilege);
      await expect(
        sql`create table public.forbidden (id integer)`.execute(apiDb),
      ).rejects.toMatchObject(insufficientPrivilege);
      await expect(
        sql`select * from public.kysely_migration_lock`.execute(workerDb),
      ).rejects.toMatchObject(insufficientPrivilege);

      await sql`revoke select (subject_key) on iam_account_erasure_evidence from ${sql.id(worker.user)}`.execute(
        owner,
      );
      await expect(
        verifyRuntimeDatabase(workerDb, "worker", worker.user),
      ).rejects.toThrow("runtime_privileges");
      await prepareDatabase(owner, logins);
      await sql`grant select (password_hash) on iam_password_authenticators to public`.execute(
        owner,
      );
      await expect(
        verifyRuntimeDatabase(workerDb, "worker", worker.user),
      ).rejects.toThrow("runtime_privileges");
      await sql`revoke select (password_hash) on iam_password_authenticators from public`.execute(
        owner,
      );
      await sql`grant ${sql.id(api.user)} to ${sql.id(worker.user)}`.execute(
        owner,
      );
      await expect(
        verifyRuntimeDatabase(workerDb, "worker", worker.user),
      ).rejects.toThrow("runtime_identity");
      await sql`revoke ${sql.id(api.user)} from ${sql.id(worker.user)}`.execute(
        owner,
      );
      await sql`create schema private_fixture`.execute(owner);
      await sql`grant usage on schema private_fixture to public`.execute(owner);
      await expect(
        verifyRuntimeDatabase(workerDb, "worker", worker.user),
      ).rejects.toThrow("runtime_privileges");
      await sql`revoke usage on schema private_fixture from public`.execute(
        owner,
      );
      await sql`alter role ${sql.id(worker.user)} in database ${sql.id(database)} set default_transaction_read_only to on`.execute(
        owner,
      );
      const readOnlyRuntime = runtime(worker);
      try {
        await expect(
          verifyRuntimeDatabase(readOnlyRuntime, "worker", worker.user),
        ).rejects.toThrow("runtime_privileges");
      } finally {
        await readOnlyRuntime.destroy();
        await sql`alter role ${sql.id(worker.user)} in database ${sql.id(database)} reset default_transaction_read_only`.execute(
          owner,
        );
      }
      await sql`alter table public.messaging_outbox rename column occurred_at to drifted_timestamp`.execute(
        owner,
      );
      await expect(
        verifyRuntimeDatabase(workerDb, "worker", worker.user),
      ).rejects.toThrow("schema_inventory");
      await sql`alter table public.messaging_outbox rename column drifted_timestamp to occurred_at`.execute(
        owner,
      );
      await sql`alter table public.iam_oauth_pending rename column expires_at to drifted_timestamp`.execute(
        owner,
      );
      await expect(
        verifyRuntimeDatabase(oauthDb, "oauth", oauth.user),
      ).rejects.toThrow("schema_inventory");
      await verifyRuntimeDatabase(apiDb, "api", api.user);
      await verifyRuntimeDatabase(workerDb, "worker", worker.user);
      await sql`alter table public.iam_oauth_pending rename column drifted_timestamp to expires_at`.execute(
        owner,
      );
      await owner
        .updateTable("iam_security_config_revisions")
        .set({ status: "superseded" })
        .execute();
      await expect(
        verifyRuntimeDatabase(apiDb, "api", api.user),
      ).rejects.toThrow("published_policy");
      await expect(prepareDatabase(owner, logins)).rejects.toThrow(
        "Database IAM bootstrap failed",
      );
      expect(
        await owner
          .selectFrom("iam_security_config_revisions")
          .select("id")
          .execute(),
      ).toEqual([{ id: initial.id }]);
      await owner
        .updateTable("iam_security_config_revisions")
        .set({ status: "published" })
        .execute();
      await sql`insert into public.kysely_migration (name, timestamp) values ('unexpected', '0')`.execute(
        owner,
      );
      await expect(
        verifyRuntimeDatabase(workerDb, "worker", worker.user),
      ).rejects.toThrow("schema_inventory");
      await sql`delete from public.kysely_migration where name = 'unexpected'`.execute(
        owner,
      );
      await sql`delete from public.kysely_migration where name = (select min(name) from public.kysely_migration)`.execute(
        owner,
      );
      await expect(
        verifyRuntimeDatabase(apiDb, "api", api.user),
      ).rejects.toThrow("schema_inventory");
    } finally {
      await Promise.all([
        apiDb.destroy(),
        workerDb.destroy(),
        oauthDb.destroy(),
        gatewayDb.destroy(),
        owner.destroy(),
      ]);
      try {
        await sql`drop database if exists ${sql.id(database)}`.execute(admin);
        await sql`drop role if exists ${sql.id(worker.user)}, ${sql.id(api.user)}, ${sql.id(oauth.user)}, ${sql.id(mcpGateway.user)}`.execute(
          admin,
        );
      } finally {
        await admin.destroy();
      }
    }
  },
  30_000,
);

async function verifyGatewayQueries(
  owner: Kysely<RuntimeDatabase>,
  gateway: Kysely<RuntimeDatabase>,
) {
  const accountId = randomUUID();
  const createdAt = new Date("2026-01-02T03:04:05.000Z");
  await owner
    .insertInto("iam_users")
    .values({
      id: accountId,
      role: "user",
      status: "active",
      session_version: 0,
      created_at: createdAt,
      updated_at: createdAt,
    })
    .execute();
  const reader = new KyselyAccountSummaryReader(
    gateway.$pickTables<keyof IamDatabase>(),
  );
  await expect(reader.findAccountSummary(accountId)).resolves.toEqual({
    createdAt,
  });
  await owner
    .insertInto("iam_login_identities")
    .values([
      {
        id: randomUUID(),
        user_id: accountId,
        kind: "username",
        normalized_value: "fixture.username",
        verification_status: "not_required",
        verified_at: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
      {
        id: randomUUID(),
        user_id: accountId,
        kind: "email",
        normalized_value: "fixture@example.test",
        verification_status: "pending",
        verified_at: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
    ])
    .execute();
  await expect(reader.findAccountSummary(accountId)).resolves.toEqual({
    username: "fixture.username",
    emailVerified: false,
    createdAt,
  });
  await expect(reader.findAccountSummary(randomUUID())).resolves.toBeNull();

  const preference = {
    user_id: accountId,
    channel: "email" as const,
    enabled: false,
    updated_at: createdAt,
  };
  await gateway
    .insertInto("notification_preferences")
    .values(preference)
    .execute();
  const preferences = new KyselyNotificationPreferenceRepositoryAdapter(
    gateway.$pickTables<keyof NotificationDatabase>(),
  );
  const stored = await preferences.find(accountId, "email");
  if (!stored) {
    throw new Error("Missing notification preference fixture");
  }
  expect(stored.update(true)).toBe(true);
  await preferences.save(stored);
  await expect(preferences.listForRecipient(accountId)).resolves.toMatchObject([
    { enabled: true },
  ]);

  const writer = new KyselyOutboxWriterAdapter(
    gateway.$pickTables<keyof MessagingDatabase>(),
  );
  const eventId = randomUUID();
  await writer.append([
    {
      eventId,
      topic: "fixture.gateway",
      version: 1,
      aggregateId: accountId,
      occurredAt: createdAt,
      payload: {},
      context: {},
    },
  ]);
  await expect(
    owner
      .selectFrom("messaging_outbox")
      .select("topic")
      .where("id", "=", eventId)
      .executeTakeFirst(),
  ).resolves.toEqual({ topic: "fixture.gateway" });

  for (const statement of [
    sql`select role from iam_users where id = ${accountId}`,
    sql`select password_hash from iam_password_authenticators`,
    sql`update iam_users set status = 'active' where id = ${accountId}`,
    sql`select payload from iam_oauth_artifacts`,
    sql`select payload from messaging_outbox where id = ${eventId}`,
    sql`update messaging_outbox set status = 'processing' where id = ${eventId}`,
    sql`delete from audit_events where subject_id = ${accountId}`,
    sql`create table public.forbidden_by_gateway (id integer)`,
  ]) {
    await expect(statement.execute(gateway)).rejects.toMatchObject({
      code: "42501",
    });
  }
}
