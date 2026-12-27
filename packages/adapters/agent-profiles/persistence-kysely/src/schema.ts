import type { Definition, ProfileState } from "@nolia/agent-profiles";
import type { ColumnType } from "kysely";
export interface ProfileDatabase {
  ai_agent_profiles: {
    id: string;
    owner_id: string;
    state: ProfileState;
    write_version: number;
    material_revision: number;
    definition: ColumnType<Definition, string, string>;
    created_at: Date;
    updated_at: Date;
  };
}
