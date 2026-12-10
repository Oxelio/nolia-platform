import type { CallToolResult } from "@modelcontextprotocol/server";

export function approvedContent(result: CallToolResult) {
  return result.isError ? undefined : result.structuredContent;
}

export function knownRefusal(error: unknown) {
  if (!(error instanceof Error) || !("code" in error)) {
    return undefined;
  }
  // The host may forward the standard protocol error. Unknown host or
  // transport errors carry no reliable statement about a write's outcome.
  const message = error.message.replace(/^MCP error -?\d+: /u, "");
  if (error.code === -32000 && message === "Authentication required") {
    return "authentication";
  }
  if (error.code === -32000 && message === "Permission denied") {
    return "permission";
  }
  if (error.code === -32602 && message === "Unsupported notification channel") {
    return "channel";
  }
  return undefined;
}
