import type {
  AuditAcceptance,
  AuditAccountExporter,
} from "@architecture/audit/application";
import {
  type ConfigurationStore,
  createIam,
  DelegatedAuthorization,
  type IamApplication,
  PublishedIamPolicies,
  type SecurityEventRecorder,
} from "@architecture/iam/application";
import type { ProtectedResource } from "@architecture/iam/domain";
import type { NodemailerEmailSenderAdapter } from "@architecture/iam-email-nodemailer";
import { Sha256EmailVerificationTokenHasherAdapter } from "@architecture/iam-email-verification-sha256";
import { Argon2PasswordHasherAdapter } from "@architecture/iam-password-argon2";
import {
  type IamDatabase,
  KyselyAccountDeletionAdapter,
  KyselyAccountExportAdapter,
  KyselyCriticalConfigurationConfirmationAdapter,
  KyselyDelegatedAuthorizationAdapter,
  KyselyEmailVerificationAdapter,
  KyselyIamUnitOfWorkAdapter,
  KyselyLoginIdentityAdapter,
  KyselyMfaAdapter,
  KyselyPasswordAuthenticatorAdapter,
  KyselyPasswordRecoveryAdapter,
  KyselySecurityConfigurationAdapter,
  KyselyUserAdapter,
} from "@architecture/iam-persistence-kysely";
import {
  createAccessTokenCodec,
  createAccessTokenResolver,
  createOAuthResourceAdmission,
  KyselyAccessTokenStore,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import {
  RedisEmailVerificationRateLimitAdapter,
  RedisSessionAdapter,
} from "@architecture/iam-session-redis";
import type { OutboxWriter } from "@architecture/messaging/application";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { AccountSecurityMailAdapter } from "#adapters/iam/account-security-mail.adapter";
import { AuditSecurityEventsAdapter } from "#adapters/iam/audit-security-events.adapter";
import { NodeAccountArchiveAdapter } from "#adapters/iam/node-account-archive.adapter";
import { NodeMfaCryptographyAdapter } from "#adapters/iam/node-mfa-cryptography.adapter";
import { NodeSecurityTokensAdapter } from "#adapters/iam/node-security-tokens.adapter";
import { RedisRecoveryOriginLimiterAdapter } from "#adapters/iam/redis-recovery-origin-limiter.adapter";
import {
  HeuristicPasswordStrengthEvaluator,
  LocalCommonPasswordChecker,
  LocalCompromisedPasswordChecker,
} from "#adapters/local-password-security.adapter";
import type { McpAdmit } from "#adapters/mcp/mcp-authorization";

import type { AppDatabase } from "./database.module.js";

export { SESSION_COOKIE_NAME } from "@architecture/iam-session-redis";

export function buildIamModule(
  database: Kysely<AppDatabase>,
  redis: Redis,
  email: NodemailerEmailSenderAdapter,
  outbox: OutboxWriter,
  accountExporter: AuditAccountExporter,
  acceptance: AuditAcceptance,
  options: {
    encryptionKey: string;
    recoveryUrl: string;
    deletionCancellationUrl: string;
    accessTokenKeys?: readonly [Buffer, ...Buffer[]] | undefined;
    delegatedResources?: readonly ProtectedResource[];
  },
): {
  iam: IamApplication;
  configuration: ConfigurationStore;
  securityEvents: SecurityEventRecorder;
  admitResource?: McpAdmit | undefined;
} {
  const db = database.$pickTables<keyof IamDatabase>();
  const createOutbox = (transaction: Kysely<IamDatabase>) =>
    new KyselyOutboxWriterAdapter(
      transaction
        .$extendTables<{
          messaging_outbox: MessagingDatabase["messaging_outbox"];
        }>()
        .$pickTables<keyof MessagingDatabase>(),
    );
  const configuration = new KyselySecurityConfigurationAdapter(
    db,
    createOutbox,
  );
  const policies = new PublishedIamPolicies(configuration),
    events = new AuditSecurityEventsAdapter(
      accountExporter,
      configuration,
      acceptance,
      new RedisRecoveryOriginLimiterAdapter(redis),
    );
  const users = new KyselyUserAdapter(db, outbox),
    identities = new KyselyLoginIdentityAdapter(db, outbox),
    passwords = new KyselyPasswordAuthenticatorAdapter(db, outbox),
    sessions = new RedisSessionAdapter(redis),
    hasher = new Argon2PasswordHasherAdapter();
  const strength = new HeuristicPasswordStrengthEvaluator(),
    common = new LocalCommonPasswordChecker(),
    compromised = new LocalCompromisedPasswordChecker();
  const deletions = new KyselyAccountDeletionAdapter(db, createOutbox);
  const delegatedStore = new KyselyDelegatedAuthorizationAdapter(
    db,
    createOutbox,
  );
  const resources = options.delegatedResources ?? [];
  const iam = createIam({
    clientAdministrationStore: delegatedStore,
    delegatedAuthorization: {
      store: delegatedStore,
      resources,
    },
    userRepository: users,
    userQueryRepository: users,
    loginIdentityRepository: identities,
    passwordAuthenticatorRepository: passwords,
    sessionRepository: sessions,
    passwordHasher: hasher,
    policies,
    passwordStrengthEvaluator: strength,
    commonPasswordChecker: common,
    compromisedPasswordChecker: compromised,
    emailSender: email,
    emailVerificationRepository: new KyselyEmailVerificationAdapter(db),
    rateLimiter: new RedisEmailVerificationRateLimitAdapter(redis),
    emailVerificationTokenHasher:
      new Sha256EmailVerificationTokenHasherAdapter(),
    unitOfWork: new KyselyIamUnitOfWorkAdapter(db, createOutbox),
    configuration,
    criticalConfigurationConfirmation:
      new KyselyCriticalConfigurationConfirmationAdapter(db),
    recovery: new KyselyPasswordRecoveryAdapter(db, createOutbox),
    mfa: new KyselyMfaAdapter(db, createOutbox),
    exports: new KyselyAccountExportAdapter(db, createOutbox),
    deletions,
    crypto: new NodeMfaCryptographyAdapter(options.encryptionKey),
    tokens: new NodeSecurityTokensAdapter(),
    mail: new AccountSecurityMailAdapter(
      email,
      options.recoveryUrl,
      options.deletionCancellationUrl,
    ),
    events,
    origins: events,
    audit: events,
    archive: new NodeAccountArchiveAdapter(),
    outbox,
  });
  const codec =
    options.accessTokenKeys && createAccessTokenCodec(options.accessTokenKeys);
  const admitResource =
    codec &&
    createOAuthResourceAdmission(
      (deadline, evaluate) =>
        delegatedStore.boundedTransaction(
          "shared",
          deadline,
          (transaction, reader) =>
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
      events,
    );
  return {
    iam,
    configuration,
    securityEvents: events,
    admitResource,
  };
}
