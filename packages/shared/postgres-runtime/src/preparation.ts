import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

import {
  type IamDatabase,
  initializeIamConfiguration,
} from "@architecture/iam-persistence-kysely";
import saslprep from "@mongodb-js/saslprep";
import { type Kysely, sql, type Transaction } from "kysely";
import { Migrator } from "kysely/migration";
import { escapeLiteral } from "pg";

import type { RuntimeDatabase } from "./database.js";
import {
  type DatabaseMigrationOptions,
  getAllMigrations,
} from "./migration-inventory.js";
import {
  migrationTable,
  runtimeAccess,
  type RuntimeKind,
  runtimeKinds,
} from "./runtime-access.js";
import { assertRuntimeIdentity } from "./runtime-preflight.js";

export interface RuntimeLogin {
  readonly user: string;
  readonly password: string;
}

export type RuntimeLogins = Readonly<Record<RuntimeKind, RuntimeLogin>>;

function scramPassword(password: string): string | null {
  try {
    return saslprep(password);
  } catch {
    return null;
  }
}

export function validateRuntimeLogins(
  logins: RuntimeLogins,
  owner?: RuntimeLogin,
): Readonly<Record<RuntimeKind, string>> {
  const entries = runtimeKinds.map((runtime) => logins[runtime]);
  const passwords = runtimeKinds.map((runtime) => {
    const password = scramPassword(logins[runtime].password);
    if (!password) {
      throw new Error("Invalid runtime login configuration");
    }
    return [runtime, password] as const;
  });
  const ownerPassword = owner ? scramPassword(owner.password) : null;
  if (
    new Set(passwords.map(([, password]) => password)).size !==
      runtimeKinds.length ||
    new Set(entries.map(({ user }) => user)).size !== runtimeKinds.length ||
    entries.some(
      ({ user }) =>
        !/^[a-z_][a-z0-9_]{0,62}$/.test(user) ||
        user.startsWith("pg_") ||
        user === "public" ||
        user === "none",
    ) ||
    (owner &&
      (!ownerPassword ||
        entries.some(({ user }) => user === owner.user) ||
        passwords.some(([, password]) => password === ownerPassword)))
  ) {
    throw new Error("Invalid runtime login configuration");
  }
  return Object.fromEntries(passwords) as Record<RuntimeKind, string>;
}

function scramVerifier(password: string): string {
  const salt = randomBytes(16);
  const iterations = 4_096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const client = createHmac("sha256", salted).update("Client Key").digest();
  const stored = createHash("sha256").update(client).digest("base64");
  const server = createHmac("sha256", salted)
    .update("Server Key")
    .digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored}:${server}`;
}

export async function assertRuntimeRolesProvisionable(
  db: Kysely<RuntimeDatabase>,
  logins: RuntimeLogins,
): Promise<void> {
  await runtimeKinds.reduce(
    (previous, runtime) =>
      previous.then(() =>
        assertRuntimeIdentity(db, logins[runtime].user, true),
      ),
    Promise.resolve(),
  );
}

function migrator(
  db: Kysely<RuntimeDatabase>,
  options: DatabaseMigrationOptions,
) {
  return new Migrator({
    db,
    migrationTableName: migrationTable,
    provider: { getMigrations: async () => getAllMigrations(options) },
  });
}

export async function migrateDatabase(
  db: Kysely<RuntimeDatabase>,
  direction: "up" | "down",
  options: DatabaseMigrationOptions = {},
): Promise<void> {
  const migrations = migrator(db, options);
  const result =
    direction === "up"
      ? await migrations.migrateToLatest()
      : await migrations.migrateDown();
  if (result.error) {
    throw new Error("Database migration failed");
  }
}

async function provisionRuntimeRole(
  trx: Transaction<RuntimeDatabase>,
  connection: { database: string; owner: string },
  runtime: RuntimeKind,
  user: string,
  password: string,
): Promise<void> {
  if (user === connection.owner) {
    throw new Error("Runtime login is the preparation identity");
  }
  const database = sql.id(connection.database);
  const role = sql.id(user);
  const exists = await sql<{ exists: boolean }>`
    select exists (select 1 from pg_catalog.pg_roles where rolname = ${user})
  `.execute(trx);
  if (!exists.rows[0]?.exists) {
    await sql`create role ${role} login noinherit`.execute(trx);
  }
  await assertRuntimeIdentity(trx, user);
  await sql`alter role ${role} password ${sql.raw(escapeLiteral(scramVerifier(password)))}`.execute(
    trx,
  );
  await sql`revoke all privileges on database ${database} from ${role}`.execute(
    trx,
  );
  await sql`grant connect on database ${database} to ${role}`.execute(trx);
  await sql`revoke all privileges on schema public from ${role}`.execute(trx);
  await sql`grant usage on schema public to ${role}`.execute(trx);
  await sql`alter role ${role} in database ${database} set search_path to public`.execute(
    trx,
  );
  await sql`revoke all privileges on all tables in schema public from ${role}`.execute(
    trx,
  );
  await sql`revoke all privileges on all sequences in schema public from ${role}`.execute(
    trx,
  );
  const columns = await sql<{ table: string; names: string[] }>`
    select c.relname as table, array_agg(a.attname order by a.attnum)::text[] as names
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid
    where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
      and a.attnum > 0 and not a.attisdropped
    group by c.relname
  `.execute(trx);
  // Revoke stale column grants before granting the exact allowlist on this connection.
  for (const entry of columns.rows) {
    await sql`revoke all privileges (${sql.join(entry.names.map((name) => sql.id(name)))})
      on ${sql.id("public", entry.table)} from ${role}`.execute(trx);
  }
  for (const [name, access] of Object.entries(runtimeAccess[runtime])) {
    const table = sql.id("public", name);
    for (const [operation, columns] of Object.entries(access)) {
      const privilege = sql.raw(operation);
      if (columns === true) {
        await sql`grant ${privilege} on ${table} to ${role}`.execute(trx);
      } else {
        await sql`grant ${privilege} (${sql.join(columns.map((column) => sql.id(column)))})
          on ${table} to ${role}`.execute(trx);
      }
    }
  }
}

export async function prepareDatabase(
  db: Kysely<RuntimeDatabase>,
  logins: RuntimeLogins,
  options: DatabaseMigrationOptions = {},
) {
  const passwords = validateRuntimeLogins(logins);
  await assertRuntimeRolesProvisionable(db, logins);
  await migrateDatabase(db, "up", options);
  try {
    await initializeIamConfiguration(db.$pickTables<keyof IamDatabase>());
  } catch {
    throw new Error("Database IAM bootstrap failed");
  }
  try {
    await db.transaction().execute(async (trx) => {
      const { rows } = await sql<{ database: string; owner: string }>`
        select current_database() as database, current_user as owner
      `.execute(trx);
      const connection = rows[0];
      if (!connection) {
        throw new Error("Missing preparation identity");
      }
      const database = sql.id(connection.database);
      await sql`revoke create on schema public from public`.execute(trx);
      await sql`revoke temporary, create on database ${database} from public`.execute(
        trx,
      );
      await runtimeKinds.reduce(
        (previous, runtime) =>
          previous.then(() =>
            provisionRuntimeRole(
              trx,
              connection,
              runtime,
              logins[runtime].user,
              passwords[runtime],
            ),
          ),
        Promise.resolve(),
      );
    });
  } catch {
    throw new Error("Database runtime role preparation failed");
  }
}
