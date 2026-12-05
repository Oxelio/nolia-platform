import {
  type IamDatabase,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import { type Kysely, sql } from "kysely";

import type { RuntimeDatabase } from "./database.js";
import { getAllMigrations } from "./migration-inventory.js";
import {
  type AccessInventory,
  columnPrivileges,
  migrationTable,
  requiredRuntimeColumns,
  runtimeAccess,
  type RuntimeKind,
  tablePrivileges,
} from "./runtime-access.js";

export type DatabasePrerequisite =
  | "runtime_identity"
  | "runtime_privileges"
  | "schema_inventory"
  | "published_policy";

export class DatabasePrerequisiteError extends Error {
  constructor(readonly prerequisite: DatabasePrerequisite) {
    super(`Database prerequisite failed: ${prerequisite}`);
  }
}

export async function assertRuntimeIdentity(
  db: Kysely<RuntimeDatabase>,
  name: string,
  allowMissing = false,
) {
  const identity = await sql<{ valid: boolean }>`
    select coalesce((
      select r.rolcanlogin and r.rolconnlimit <> 0
        and (r.rolvaliduntil is null or r.rolvaliduntil > clock_timestamp())
        and not (r.rolsuper or r.rolcreatedb or r.rolcreaterole or r.rolreplication or r.rolbypassrls)
        and not exists (select 1 from pg_catalog.pg_auth_members where member = r.oid)
        and not exists (
          select 1 from pg_catalog.pg_shdepend as d
          where d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid and d.deptype = 'o'
        )
      from pg_catalog.pg_roles r where r.rolname = ${name}
    ), ${allowMissing}) as valid
  `.execute(db);
  if (!identity.rows[0]?.valid) {
    throw new DatabasePrerequisiteError("runtime_identity");
  }
}

interface RelationPrivileges {
  table_name: string;
  is_table: boolean;
  permissions: (typeof tablePrivileges)[number][];
  grant_option: boolean;
  column_name: string | null;
  column_permissions: (typeof columnPrivileges)[number][];
  column_grant_option: boolean;
}

async function assertRelationPrivileges(
  db: Kysely<RuntimeDatabase>,
  inventory: AccessInventory,
) {
  const result = await sql<RelationPrivileges>`
    select c.relname as table_name,
           c.relkind in ('r', 'p') as is_table,
           array(select p from unnest(${tablePrivileges}::text[]) as p
                 where has_table_privilege(c.oid, p)) as permissions,
           has_table_privilege(c.oid, ${tablePrivileges.map((p) => p + " WITH GRANT OPTION").join(",")}) as grant_option,
           a.attname as column_name,
           array(select p from unnest(${columnPrivileges}::text[]) as p
                 where has_column_privilege(c.oid, a.attnum, p)) as column_permissions,
           has_column_privilege(c.oid, a.attnum, ${columnPrivileges.map((p) => p + " WITH GRANT OPTION").join(",")})
             as column_grant_option
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    left join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
  `.execute(db);
  const relations = new Map<string, Set<string>>();
  for (const {
    table_name: table,
    column_name: column,
    is_table: isTable,
  } of result.rows) {
    if (inventory[table] && !isTable) {
      throw new DatabasePrerequisiteError("schema_inventory");
    }
    const columns = relations.get(table) ?? new Set<string>();
    if (column) {
      columns.add(column);
    }
    relations.set(table, columns);
  }
  for (const [table, access] of Object.entries(inventory)) {
    const columns = relations.get(table);
    if (
      !columns ||
      requiredRuntimeColumns[table]?.some((column) => !columns.has(column)) ||
      Object.values(access).some(
        (grant) =>
          grant !== true && grant.some((column) => !columns.has(column)),
      )
    ) {
      throw new DatabasePrerequisiteError("schema_inventory");
    }
  }
  for (const row of result.rows) {
    const { table_name: table, column_name: column } = row;
    const access = inventory[table] ?? {};
    if (
      row.grant_option ||
      row.column_grant_option ||
      tablePrivileges.some(
        (p) => row.permissions.includes(p) !== (access[p] === true),
      ) ||
      (column &&
        columnPrivileges.some((p) => {
          const grant = access[p];
          const expected = grant === true || (grant?.includes(column) ?? false);
          return row.column_permissions.includes(p) !== expected;
        }))
    ) {
      throw new DatabasePrerequisiteError("runtime_privileges");
    }
  }
}

export async function verifyRuntimeDatabase(
  db: Kysely<RuntimeDatabase>,
  runtime: RuntimeKind,
  role: string,
): Promise<void> {
  let phase: DatabasePrerequisite = "runtime_identity";
  try {
    await db
      .transaction()
      .setAccessMode("read only")
      .execute(async (trx) => {
        const session = await sql<{ valid: boolean }>`
        select session_user = ${role} and current_user = ${role}
          and current_schemas(false) = array['public'::name] as valid
      `.execute(trx);
        if (!session.rows[0]?.valid) {
          throw new DatabasePrerequisiteError("runtime_identity");
        }
        await assertRuntimeIdentity(trx, role);
        phase = "runtime_privileges";
        const scope = await sql<{ valid: boolean }>`
        select has_database_privilege(current_database(), 'CONNECT')
          and not pg_is_in_recovery()
          and current_setting('default_transaction_read_only') = 'off'
          and not has_database_privilege(current_database(), 'CREATE, TEMP, CONNECT WITH GRANT OPTION')
          and has_schema_privilege('public', 'USAGE')
          and not has_schema_privilege('public', 'USAGE WITH GRANT OPTION')
          and not exists (
            select 1 from pg_catalog.pg_namespace n
            where has_schema_privilege(n.oid, 'CREATE') or (
              n.nspname not in ('public', 'information_schema')
              and left(n.nspname, 3) <> 'pg_'
              and has_schema_privilege(n.oid, 'USAGE')
            )
          )
          and not exists (
            select 1 from pg_catalog.pg_class c
            join pg_catalog.pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and case when c.relkind = 'S'
              then has_sequence_privilege(c.oid, 'USAGE, SELECT, UPDATE') else false end
          )
          and not exists (
            select 1 from pg_catalog.pg_proc p
            join pg_catalog.pg_namespace n on n.oid = p.pronamespace
            where p.prosecdef and n.nspname = 'public' and has_function_privilege(p.oid, 'EXECUTE')
          ) as valid
      `.execute(trx);
        if (!scope.rows[0]?.valid) {
          throw new DatabasePrerequisiteError("runtime_privileges");
        }
        await assertRelationPrivileges(trx, runtimeAccess[runtime]);
        phase = "schema_inventory";
        const records = await sql<{ name: string }>`
        select name from ${sql.id("public", migrationTable)}
      `.execute(trx);
        const expected = new Set(Object.keys(getAllMigrations()));
        if (
          records.rows.length !== expected.size ||
          records.rows.some(({ name }) => !expected.has(name))
        ) {
          throw new DatabasePrerequisiteError("schema_inventory");
        }
        phase = "published_policy";
        await new KyselyPublishedConfigurationReader(
          trx.$pickTables<keyof IamDatabase>(),
        ).readPublished();
      });
  } catch (error) {
    if (error instanceof DatabasePrerequisiteError) {
      throw error;
    }
    throw new DatabasePrerequisiteError(phase);
  }
}
