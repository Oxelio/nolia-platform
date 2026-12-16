import { AcceptAuditEntryUseCase } from "@architecture/audit/application";
import { Sha256AuditPseudonymizerAdapter } from "@architecture/audit-sha256";
import { DelegatedAuthorization } from "@architecture/iam/application";
import type { ProtectedResource } from "@architecture/iam/domain";
import { IamAuditSecurityEventRecorder } from "@architecture/iam-audit-bridge";
import {
  type IamDatabase,
  KyselyDelegatedAuthorizationAdapter,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import {
  createAccessTokenCodec,
  createAccessTokenResolver,
  createOAuthResourceAdmission,
  KyselyAccessTokenStore,
  parseAccessTokenKeys,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import {
  createPostgresDatabase,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";

export async function buildFixtureAdmission(
  database: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  },
  tokenKeyConfig: string | undefined,
  resources: readonly ProtectedResource[],
) {
  const tokenKeys = parseAccessTokenKeys(tokenKeyConfig);
  const db = createPostgresDatabase({ ...database, max: 2 });
  try {
    await verifyRuntimeDatabase(db, "mcpGateway", database.user);
    const iam = db.$pickTables<keyof IamDatabase>();
    const store = new KyselyDelegatedAuthorizationAdapter(iam);
    const outbox = new KyselyOutboxWriterAdapter(
      db.$pickTables<keyof MessagingDatabase>(),
    );
    const audit = new IamAuditSecurityEventRecorder(
      new KyselyPublishedConfigurationReader(iam),
      new AcceptAuditEntryUseCase(
        outbox,
        new Sha256AuditPseudonymizerAdapter(),
      ),
    );
    const codec = createAccessTokenCodec(tokenKeys);
    const admit = createOAuthResourceAdmission(
      (deadline, evaluate) =>
        store.boundedTransaction("shared", deadline, (transaction, reader) =>
          evaluate({
            reader,
            resolveAccessToken: createAccessTokenResolver(
              new KyselyAccessTokenStore(transaction),
              codec,
              resources,
            ),
          }),
        ),
      new DelegatedAuthorization(resources),
      audit,
    );
    return { admit, close: () => db.destroy() };
  } catch (error) {
    await db.destroy();
    throw error;
  }
}
