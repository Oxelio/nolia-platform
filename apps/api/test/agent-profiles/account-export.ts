import { randomUUID } from "node:crypto";

import {
  PublishedIamPolicies,
  RequestAccountExportUseCase,
} from "@architecture/iam/application";
import {
  type IamDatabase,
  KyselyAccountExportAdapter,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import { type RuntimeDatabase } from "@architecture/postgres-runtime";
import { type Kysely } from "kysely";

import { NodeAccountArchiveAdapter } from "#adapters/iam/node-account-archive.adapter";
import { bindPrivateProfiles } from "#composition-root/agent-profiles.module";
/** Extract stored (uncompressed) JSON entries from the standard Node archive used by the product. */
function entries(archive: Uint8Array) {
  const data = Buffer.from(archive),
    files = new Map<string, unknown>();
  let pos = 0;
  while (pos + 30 <= data.length && data.readUInt32LE(pos) === 0x04034b50) {
    const size = data.readUInt32LE(pos + 18),
      names = data.readUInt16LE(pos + 26),
      extra = data.readUInt16LE(pos + 28),
      offset = pos + 30 + names + extra;
    const name = data.subarray(pos + 30, pos + 30 + names).toString();
    files.set(
      name,
      JSON.parse(data.subarray(offset, offset + size).toString()),
    );
    pos = offset + size;
  }
  return files;
}
export async function exportPrivateData(
  api: Kysely<RuntimeDatabase>,
  subject: string,
) {
  const db = api.$pickTables<keyof IamDatabase>();
  const profiles = bindPrivateProfiles(api);
  const exports = new KyselyAccountExportAdapter(
    db,
    (trx) =>
      new KyselyOutboxWriterAdapter(
        trx
          .$extendTables<{
            messaging_outbox: MessagingDatabase["messaging_outbox"];
          }>()
          .$pickTables<keyof MessagingDatabase>(),
      ),
  );
  // This focused fixture already has a synthetic confirmed IAM session. The surrounding IAM integration suite owns credential verification.
  const usecase = new RequestAccountExportUseCase(
    new PublishedIamPolicies(new KyselyPublishedConfigurationReader(db)),
    {
      strong: async (owner, session) => {
        if (owner !== subject || session !== "confirmed-fixture") {
          throw new Error("unexpected fixture identity");
        }
        return { success: true, value: 1 };
      },
    },
    exports,
    { findActiveForUser: async () => [] },
    { exportFor: async () => [] },
    { exportFor: (owner) => profiles.list(owner) },
    new NodeAccountArchiveAdapter(),
    { identifier: randomUUID },
  );
  const result = await usecase.execute({
    userId: subject,
    sessionId: "confirmed-fixture",
    password: randomUUID(),
  });
  if (!result.success) {
    throw new Error(result.error.code);
  }
  const archive = await exports.take(subject, result.value.id, new Date());
  if (!archive) {
    throw new Error("missing generated archive");
  }
  return entries(archive);
}
