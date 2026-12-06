import {
  DelegatedAdmissionErrors,
  type DelegatedAdmissionOutput,
} from "@architecture/iam/application";
import { mcpBootstrapPermission } from "@architecture/mcp-resource";

import { mcpMetadataPath, type McpOptions } from "#config/mcp.config";

export type McpAdmit = (input: {
  readonly token: string | undefined;
  readonly resourceId: string;
  readonly permission: string;
  readonly advisoryPermission?: string;
  readonly deadline: number;
}) => Promise<DelegatedAdmissionOutput>;

export interface AdmissionFailure {
  readonly status: 401 | 403;
  readonly challenge?: string;
}

export function admissionFailure(
  issuer: McpOptions["issuer"],
  permission: string,
  error: Extract<DelegatedAdmissionOutput, { success: false }>["error"],
): AdmissionFailure {
  const metadata = `Bearer resource_metadata="${issuer}${mcpMetadataPath}"`;
  if (error.code === DelegatedAdmissionErrors.insufficientPermission.code) {
    return error.recoveryPermission === permission
      ? {
          status: 403,
          challenge: `${metadata}, error="insufficient_scope", scope="${permission}"`,
        }
      : { status: 403 };
  }
  const code =
    error.code === DelegatedAdmissionErrors.unusableCredential.code
      ? ', error="invalid_token"'
      : "";
  return {
    status: 401,
    challenge: `${metadata}${code}, scope="${mcpBootstrapPermission}"`,
  };
}

export function presentedBearer(header: string | undefined) {
  if (header === undefined) {
    return undefined;
  }
  // An empty artifact is unusable. Keep malformed header contents outside IAM.
  return /^Bearer +([a-z0-9._~+/-]+=*)$/i.exec(header)?.[1] ?? "";
}

export type McpAdmittedActor = Extract<
  DelegatedAdmissionOutput,
  { success: true }
>["value"];
