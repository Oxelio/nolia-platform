import {
  mcpBootstrapPermission,
  mcpPermissions,
} from "@architecture/mcp-resource";

import { metadataPath } from "./config.js";
import type { PeerResponse } from "./transport.js";

function jsonContentType(value: string | undefined) {
  return /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/iu.test(
    value ?? "",
  );
}

const relayStatuses = new Set([
  200, 202, 400, 401, 403, 404, 405, 406, 413, 415, 500, 503,
]);

export function validateRelay(peer: PeerResponse, issuer: string) {
  if (!relayStatuses.has(peer.status)) {
    return false;
  }
  if (peer.status === 202 && (peer.body.byteLength !== 0 || peer.contentType)) {
    return false;
  }
  if (
    peer.status !== 202 &&
    !(
      jsonContentType(peer.contentType) ||
      (peer.status === 200 &&
        /^text\/event-stream(?:;\s*charset=utf-8)?$/iu.test(
          peer.contentType ?? "",
        ))
    )
  ) {
    return false;
  }
  if (peer.challenge === undefined) {
    return peer.status !== 401;
  }
  const metadata = `Bearer resource_metadata="${issuer}${metadataPath}"`;
  switch (peer.status) {
    case 401:
      return ["", ', error="invalid_token"'].some(
        (error) =>
          peer.challenge ===
          `${metadata}${error}, scope="${mcpBootstrapPermission}"`,
      );
    case 403:
      return Object.values(mcpPermissions).some(
        (permission) =>
          peer.challenge ===
          `${metadata}, error="insufficient_scope", scope="${permission}"`,
      );
    default:
      return false;
  }
}
