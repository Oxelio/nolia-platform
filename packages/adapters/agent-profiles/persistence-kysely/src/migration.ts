import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";
async function up(db: Kysely<unknown>) {
  await db.schema
    .createTable("ai_agent_profiles")
    .addColumn("id", "uuid", (c) => c.primaryKey())
    .addColumn("owner_id", "uuid", (c) =>
      c.notNull().references("iam_users.id").onDelete("cascade"),
    )
    .addColumn("state", "varchar(12)", (c) => c.notNull())
    .addColumn("write_version", "integer", (c) => c.notNull())
    .addColumn("material_revision", "integer", (c) => c.notNull())
    .addColumn("definition", "jsonb", (c) => c.notNull())
    .addColumn("created_at", "timestamptz", (c) => c.notNull())
    .addColumn("updated_at", "timestamptz", (c) => c.notNull())
    .addCheckConstraint(
      "ai_profiles_state",
      sql`state in ('draft','active','archived')`,
    )
    .addCheckConstraint(
      "ai_profiles_versions",
      sql`material_revision >= 1 and write_version >= material_revision`,
    )
    .execute();
  await db.schema
    .createIndex("ai_agent_profiles_owner_state_id")
    .on("ai_agent_profiles")
    .columns(["owner_id", "state", "id"])
    .execute();
}
export const agentProfileMigrations: Record<string, Migration> = {
  "016_create_private_agent_profiles": {
    up,
    down: async (db) => {
      // Check and drop under a single exclusive lock: a concurrent writer can never slip between them.
      await sql`
        do $guard$
        begin
          lock table ai_agent_profiles in access exclusive mode;
          if exists (select 1 from ai_agent_profiles) then
            raise exception 'Saved private profiles require a forward migration; preserve account export and erasure.';
          end if;
          drop table ai_agent_profiles;
        end;
        $guard$
      `.execute(db);
    },
  },
};
