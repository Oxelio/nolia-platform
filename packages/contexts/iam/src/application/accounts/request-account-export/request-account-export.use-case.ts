import { Result } from "@architecture/foundation";

import type {
  AccountArchiveBuilder,
  AccountAuditData,
  AccountExportStore,
  AccountProfileData,
} from "#accounts/account-data/account-data.ports";
import type { AccountSecurityPolicyReader } from "#accounts/account-policy.reader";
import type { SecurityTokens } from "#accounts/security-effects";
import type { Reauthentication } from "#authentication/reauthentication";
import type { SessionRepository } from "#ports/session.repository";
import { UserIdentifierValueObject } from "#value-objects/user-identifier.value-object";

import {
  type RequestAccountExport,
  RequestAccountExportErrors,
  type RequestAccountExportInput,
  type RequestAccountExportOutput,
} from "./request-account-export.contracts.js";

export class RequestAccountExportUseCase implements RequestAccountExport {
  constructor(
    private readonly policies: AccountSecurityPolicyReader,
    private readonly reauthentication: Pick<Reauthentication, "strong">,
    private readonly store: AccountExportStore,
    private readonly sessions: Pick<SessionRepository, "findActiveForUser">,
    private readonly audit: AccountAuditData,
    private readonly profiles: AccountProfileData,
    private readonly archive: AccountArchiveBuilder,
    private readonly tokens: Pick<SecurityTokens, "identifier">,
  ) {}
  async execute(
    input: RequestAccountExportInput,
  ): Promise<RequestAccountExportOutput> {
    const captured = await this.policies.getAccountSecurityPolicy();
    if (!captured.accounts.export) {
      return Result.failure(RequestAccountExportErrors.disabled);
    }
    const authorized = await this.reauthentication.strong(
      input.userId,
      input.sessionId,
      input.password,
      input.code,
      captured.authentication,
    );
    if (!authorized.success) {
      return authorized;
    }
    const id = UserIdentifierValueObject.create(input.userId);
    if (!id.success) {
      return Result.failure(RequestAccountExportErrors.notFound);
    }
    const request = await this.store.reserve(
      input.userId,
      this.tokens.identifier(),
      new Date(),
    );
    if (!request) {
      return Result.failure(RequestAccountExportErrors.disabled);
    }
    if (!request.created) {
      return Result.success({ id: request.id, status: request.status });
    }
    try {
      const [data, sessions, auditEvents, profiles] = await Promise.all([
        this.store.readData(input.userId),
        this.sessions.findActiveForUser(id.value),
        this.audit.exportFor(input.userId),
        this.profiles.exportFor(input.userId),
      ]);
      if (!data) {
        return Result.failure(RequestAccountExportErrors.notFound);
      }
      const manifest = {
        format: "architecture-account-export",
        version: data.projectWorkspace ? 5 : 4,
        generatedAt: new Date().toISOString(),
        files: [
          "account.json",
          "sessions.json",
          "security-events.json",
          "requests.json",
          "delegated-authorizations.json",
          "agent-profiles.json",
          ...(data.projectWorkspace ? ["project-workspace.json"] : []),
        ],
      };
      const files = {
        "manifest.json": JSON.stringify(manifest, null, 2),
        "account.json": JSON.stringify(data.account, null, 2),
        ...(data.projectWorkspace
          ? {
              "project-workspace.json": JSON.stringify(
                data.projectWorkspace,
                null,
                2,
              ),
            }
          : {}),
        "sessions.json": JSON.stringify(
          sessions.map((session) => ({
            createdAt: session.createdAt,
            lastActivityAt: session.lastActivityAt,
            expiresAt: session.expiresAt,
            client: session.client,
            network: session.network,
          })),
          null,
          2,
        ),
        "security-events.json": JSON.stringify(auditEvents, null, 2),
        "requests.json": JSON.stringify(data.requests, null, 2),
        "agent-profiles.json": JSON.stringify(profiles, null, 2),
        "delegated-authorizations.json": JSON.stringify(
          data.delegatedAuthorizations,
          null,
          2,
        ),
      };
      const completed = await this.store.complete(
        request.id,
        this.archive.build(files),
        new Date(),
      );
      if (!completed) {
        return Result.failure(RequestAccountExportErrors.notFound);
      }
    } catch (error_) {
      const operationError = error_;
      try {
        await this.store.fail(request.id, new Date());
      } catch (error_) {
        throw new AggregateError(
          [operationError, error_],
          "Account export generation and failure recording failed",
        );
      }
      throw operationError;
    }
    return Result.success({ id: request.id, status: "ready" });
  }
}
