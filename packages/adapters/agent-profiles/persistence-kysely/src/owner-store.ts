import {
  type Mutation,
  type OwnerRecords,
  type OwnerStore,
  parseDefinition,
  type PersonalProfile,
  ProfileError,
} from "@nolia/agent-profiles";
import type { Kysely, Selectable } from "kysely";

import type { ProfileDatabase } from "./schema.js";
export interface ProfileTransaction {
  database: Kysely<ProfileDatabase>;
  ownerIsActive(owner: string): Promise<boolean>;
  accepted(owner: string, profile: string, action: Mutation): Promise<void>;
}
export type RunProfileTransaction = <T>(
  run: (tx: ProfileTransaction) => Promise<T>,
) => Promise<T>;
type Row = Selectable<ProfileDatabase["ai_agent_profiles"]>;
export function toProfile(row: Row): PersonalProfile {
  return {
    id: row.id,
    state: row.state,
    writeVersion: row.write_version,
    materialRevision: row.material_revision,
    definition: parseDefinition(row.definition),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
function writable(p: PersonalProfile) {
  return {
    state: p.state,
    write_version: p.writeVersion,
    material_revision: p.materialRevision,
    definition: JSON.stringify(p.definition),
    updated_at: new Date(p.updatedAt),
  };
}
class ScopedRecords implements OwnerRecords {
  constructor(
    private readonly tx: ProfileTransaction,
    private readonly owner: string,
  ) {}
  private query() {
    return this.tx.database
      .selectFrom("ai_agent_profiles")
      .selectAll()
      .where("owner_id", "=", this.owner);
  }
  async list(activeOnly: boolean) {
    let select = this.query();
    if (activeOnly) {
      select = select.where("state", "=", "active");
    }
    return (await select.orderBy("id", "asc").execute()).map(toProfile);
  }
  async get(id: string) {
    const row = await this.query().where("id", "=", id).executeTakeFirst();
    return row ? toProfile(row) : null;
  }
  async insert(p: PersonalProfile) {
    await this.tx.database
      .insertInto("ai_agent_profiles")
      .values({
        ...writable(p),
        id: p.id,
        owner_id: this.owner,
        created_at: new Date(p.createdAt),
      })
      .execute();
  }
  async update(previous: PersonalProfile, next: PersonalProfile) {
    const row = await this.tx.database
      .updateTable("ai_agent_profiles")
      .set(writable(next))
      .where("owner_id", "=", this.owner)
      .where("id", "=", previous.id)
      .where("write_version", "=", previous.writeVersion)
      .executeTakeFirst();
    return row.numUpdatedRows === 1n;
  }
  event(id: string, action: Mutation) {
    return this.tx.accepted(this.owner, id, action);
  }
}
export class KyselyProfileStore implements OwnerStore {
  constructor(private readonly transaction: RunProfileTransaction) {}
  withOwner<T>(id: string, action: (r: OwnerRecords) => Promise<T>) {
    return this.transaction(async (tx) => {
      if (!(await tx.ownerIsActive(id))) {
        throw new ProfileError("inactive-owner");
      }
      return action(new ScopedRecords(tx, id));
    });
  }
}
