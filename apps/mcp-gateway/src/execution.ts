import { AcceptAuditEntryUseCase } from "@architecture/audit/application";
import { Sha256AuditPseudonymizerAdapter } from "@architecture/audit-sha256";
import {
  DelegatedAdmissionErrors,
  type DelegatedAdmissionOutput,
  DelegatedAuthorization,
  GetCurrentAccountSummaryUseCase,
} from "@architecture/iam/application";
import { IamAuditSecurityEventRecorder } from "@architecture/iam-audit-bridge";
import {
  type IamDatabase,
  KyselyAccountSummaryReader,
  KyselyDelegatedAuthorizationAdapter,
  KyselyPublishedConfigurationReader,
} from "@architecture/iam-persistence-kysely";
import {
  createAccessTokenCodec,
  createAccessTokenResolver,
  createOAuthResourceAdmission,
  KyselyAccessTokenStore,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import {
  notificationChannels,
  type Outcome,
} from "@architecture/mcp-execution-contract";
import {
  createMcpResource,
  mcpBootstrapPermission,
  mcpPermissions,
  mcpResourceId,
} from "@architecture/mcp-resource";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import {
  GetNotificationPreferencesUseCase,
  UpdateNotificationPreferenceUseCase,
} from "@architecture/notifications/application";
import {
  KyselyNotificationPreferenceRepositoryAdapter,
  type NotificationDatabase,
} from "@architecture/notifications-persistence-kysely";
import {
  createPostgresDatabase,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";

import type { Intent } from "./binding.js";
import type { GatewayConfig } from "./config.js";

const policies = {
  bootstrap: { permission: mcpBootstrapPermission },
  get_my_account: { permission: mcpPermissions.accountRead },
  get_notification_preferences: {
    permission: mcpPermissions.notificationPreferencesRead,
    advisoryPermission: mcpPermissions.notificationPreferencesWrite,
  },
  set_notification_preference: {
    permission: mcpPermissions.notificationPreferencesWrite,
  },
} as const;

export type Execute = (input: {
  intent: Intent;
  credential: string | undefined;
  deadline: number;
  signal: AbortSignal;
}) => Promise<Outcome>;

function isUnavailable(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  return (
    typeof error.code === "string" &&
    /^(08[A-Z0-9]{3}|55P03|57014|57P0[1-5]|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE)$/u.test(
      error.code,
    )
  );
}

function rejectedAdmission(
  error: Extract<DelegatedAdmissionOutput, { success: false }>["error"],
  permission: string,
): Outcome {
  switch (error.code) {
    case DelegatedAdmissionErrors.missingCredential.code:
      return { kind: "missing" };
    case DelegatedAdmissionErrors.unusableCredential.code:
      return { kind: "invalid" };
    case DelegatedAdmissionErrors.insufficientPermission.code:
      return {
        kind:
          error.recoveryPermission === permission ? "insufficient" : "denied",
      };
    default:
      return { kind: "technical" };
  }
}

export async function initializeExecution(config: GatewayConfig) {
  const db = createPostgresDatabase({
    ...config.database,
    max: 4,
    connectionTimeoutMillis: 1000,
    options: "-c statement_timeout=1500 -c lock_timeout=500",
  });
  try {
    await verifyRuntimeDatabase(db, "mcpGateway", config.database.user);
    const iam = db.$pickTables<keyof IamDatabase>();
    const configuration = new KyselyPublishedConfigurationReader(iam);
    const outbox = new KyselyOutboxWriterAdapter(
      db.$pickTables<keyof MessagingDatabase>(),
    );
    const audit = new IamAuditSecurityEventRecorder(
      configuration,
      new AcceptAuditEntryUseCase(
        outbox,
        new Sha256AuditPseudonymizerAdapter(),
      ),
    );
    const delegatedStore = new KyselyDelegatedAuthorizationAdapter(iam);
    const resources = [createMcpResource(config.resourceUri)];
    const authority = new DelegatedAuthorization(resources);
    const codec = createAccessTokenCodec(config.tokenKeys);
    const account = new GetCurrentAccountSummaryUseCase(
      new KyselyAccountSummaryReader(iam),
    );
    const preferences = new KyselyNotificationPreferenceRepositoryAdapter(
      db.$pickTables<keyof NotificationDatabase>(),
    );
    const getPreferences = new GetNotificationPreferencesUseCase(preferences);
    const updatePreference = new UpdateNotificationPreferenceUseCase(
      preferences,
    );

    const executeOperation = async (
      intent: Intent,
      admission: Extract<DelegatedAdmissionOutput, { success: true }>["value"],
    ): Promise<Outcome> => {
      const { accountId: actorUserId, advisoryPermissionGranted } = admission;
      switch (intent.operation) {
        case "bootstrap":
          return { kind: "ok" };
        case "get_my_account": {
          const result = await account.execute({ actorUserId });
          if (!result.success) {
            return { kind: "accountUnavailable" };
          }
          const { username, emailVerified, createdAt } = result.value;
          return {
            kind: "ok",
            data: {
              identifier: username ?? "••••@••••",
              ...(emailVerified === undefined ? {} : { emailVerified }),
              creationDate: createdAt.slice(0, 10),
            },
          };
        }
        case "get_notification_preferences": {
          const result = await getPreferences.execute({ actorUserId });
          if (!result.success) {
            return { kind: "operationTechnical" };
          }
          return {
            kind: "ok",
            data: {
              preferences: notificationChannels.map((channel) => ({
                channel,
                enabled:
                  result.value.find(
                    (preference) => preference.channel === channel,
                  )?.enabled ?? true,
              })),
              canChange: advisoryPermissionGranted === true,
            },
          };
        }
        case "set_notification_preference": {
          const result = await updatePreference.execute({
            actorUserId,
            ...intent.arguments,
          });
          return result.success
            ? { kind: "ok", data: intent.arguments }
            : { kind: "operationTechnical" };
        }
        default:
          return { kind: "technical" };
      }
    };

    const execute: Execute = async ({
      intent,
      credential,
      deadline,
      signal,
    }) => {
      function current() {
        return !signal.aborted && performance.now() < deadline;
      }
      function guard() {
        if (!current()) {
          throw new Error("MCP deadline elapsed");
        }
      }
      const admit = createOAuthResourceAdmission(
        (deadline, evaluate) =>
          delegatedStore.boundedTransaction(
            "shared",
            deadline,
            async (transaction, reader) => {
              guard();
              const result = await evaluate({
                reader,
                resolveAccessToken: createAccessTokenResolver(
                  new KyselyAccessTokenStore(transaction),
                  codec,
                  resources,
                ),
              });
              guard();
              return result;
            },
          ),
        authority,
        audit,
      );
      const policy = policies[intent.operation];
      let accepted = false;
      try {
        guard();
        const admission = await admit({
          ...policy,
          resourceId: mcpResourceId,
          token: credential,
          deadline,
        });
        if (!admission.success) {
          return rejectedAdmission(admission.error, policy.permission);
        }
        accepted = true;
        guard();
        return await executeOperation(intent, admission.value);
      } catch (error) {
        const unavailable = !current() || isUnavailable(error);
        console.error(
          unavailable
            ? "mcp_gateway.execution_unavailable"
            : "mcp_gateway.execution_failed",
        );
        return accepted
          ? {
              kind: unavailable ? "operationUnavailable" : "operationTechnical",
            }
          : { kind: unavailable ? "unavailable" : "technical" };
      }
    };
    return { execute, close: () => db.destroy() };
  } catch (error) {
    await db.destroy();
    throw error;
  }
}
