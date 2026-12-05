import type { ConfigurationRevision } from "@architecture/iam/application";
import { parseStoredSecurityPolicy } from "@architecture/iam/domain";
import type { Selectable } from "kysely";

import type { IamSecurityConfigRevisionTable } from "#persistence/schema";

type ConfigurationRow = Selectable<IamSecurityConfigRevisionTable>;

export function configurationMetadata(row: Omit<ConfigurationRow, "values">) {
  return {
    id: row.id,
    version: row.version,
    createdBy: row.created_by,
    createdAt: row.created_at,
    previousRevisionId: row.previous_revision_id,
    representationVersion: row.representation_version,
    status: row.status,
    publishedAt: row.published_at,
    changes: row.comparison_data,
    justification: row.justification,
    origin: row.origin,
    restoredFromRevisionId: row.restored_from_revision_id,
  };
}
export function configurationRevision(
  row: ConfigurationRow,
): ConfigurationRevision {
  const parsed = parseStoredSecurityPolicy(
    row.values,
    row.representation_version,
  );
  if (!parsed.success) {
    throw new Error(
      `Unsupported or corrupt IAM configuration revision ${row.id} (representation ${row.representation_version})`,
    );
  }
  return { ...configurationMetadata(row), values: parsed.value };
}
