import { once } from "node:events";

import {
  type IamDatabase,
  KyselyDelegatedAuthorizationAdapter,
} from "@architecture/iam-persistence-kysely";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import {
  createPostgresDatabase,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";

const database = new URL(
  process.env["MCP_REVOCATION_FIXTURE_DATABASE_URL"] ?? "",
);
const account = process.env["MCP_REVOCATION_FIXTURE_ACCOUNT"];
const grantId = process.env["MCP_REVOCATION_FIXTURE_GRANT"];
const send = process.send?.bind(process);
if (
  !database.pathname.startsWith("/iam_refactor_test_mcp_") ||
  !account ||
  !grantId ||
  !send
) {
  throw new Error("Expected a disposable revocation fixture and an IPC parent");
}

const db = createPostgresDatabase({ connectionString: database.href, max: 1 });
try {
  await verifyRuntimeDatabase(db, "api", database.username);
  const store = new KyselyDelegatedAuthorizationAdapter(
    db.$pickTables<keyof IamDatabase>(),
    (transaction) =>
      new KyselyOutboxWriterAdapter(
        transaction
          .$extendTables<{
            messaging_outbox: MessagingDatabase["messaging_outbox"];
          }>()
          .$pickTables<keyof MessagingDatabase>(),
      ),
  );
  const command = once(process, "message");
  send({ type: "ready", pid: process.pid });
  const [message] = await command;
  if (message !== "revoke") {
    throw new Error("Unexpected revocation fixture command");
  }
  await store.write(account, async (writer) => {
    const grant = await writer.grant(account, grantId);
    if (!grant) {
      throw new Error("Missing synthetic grant");
    }
    await writer.saveGrantRestriction(grant.revoke(new Date()), "revocation");
  });
  send("revoked");
} finally {
  await db.destroy();
  process.disconnect?.();
}
