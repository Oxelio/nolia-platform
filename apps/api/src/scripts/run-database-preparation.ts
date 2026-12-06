import {
  createPostgresDatabase,
  type RuntimeKind,
  runtimeKinds,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";
import {
  assertRuntimeRolesProvisionable,
  migrateDatabase,
  prepareDatabase,
  validateRuntimeLogins,
} from "@architecture/postgres-runtime/preparation";

import {
  loadDatabasePreparationConfig,
  loadOAuthProtocolReset,
  loadRuntimeLogins,
} from "./preparation-config.js";

export async function runDatabasePreparation(
  operation: "up" | "down" | "reset",
) {
  let phase = "configuration";
  try {
    const config = loadDatabasePreparationConfig();
    const logins = operation === "down" ? undefined : loadRuntimeLogins();
    const allowOAuthProtocolReset =
      operation === "up" && loadOAuthProtocolReset();
    if (logins) {
      validateRuntimeLogins(logins, config);
    }
    const owner = createPostgresDatabase({ ...config, max: 1 });
    try {
      if (operation === "reset" && logins) {
        phase = "runtime identity validation";
        await assertRuntimeRolesProvisionable(owner, logins);
        phase = "reset";
        await owner.schema.dropSchema("public").ifExists().cascade().execute();
        await owner.schema.createSchema("public").execute();
      }
      phase = "migration and bootstrap";
      if (logins) {
        await prepareDatabase(owner, logins, { allowOAuthProtocolReset });
      } else {
        await migrateDatabase(owner, "down");
      }
    } finally {
      await owner.destroy();
    }
    if (logins) {
      phase = "runtime prerequisite validation";
      const verifyRuntime = async (runtime: RuntimeKind) => {
        const { user, password } = logins[runtime];
        const connection = createPostgresDatabase({
          ...config,
          user,
          password,
          max: 1,
        });
        try {
          await verifyRuntimeDatabase(connection, runtime, user);
        } finally {
          await connection.destroy();
        }
      };
      await runtimeKinds.reduce(
        (previous, runtime) => previous.then(() => verifyRuntime(runtime)),
        Promise.resolve(),
      );
    }
    console.log("Database preparation operation succeeded");
  } catch {
    console.error(`Database preparation failed: ${phase}`);
    process.exitCode = 1;
  }
}
