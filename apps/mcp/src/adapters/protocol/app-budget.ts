import { requestBudgetMs } from "@architecture/mcp-execution-contract";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  isJSONRPCResultResponse,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";

import { mcpAppUri } from "./mcp-app-resource.js";
import { serveProtocol } from "./protocol.js";

export async function assertMcpAppResponseBudget(html: string) {
  const issuer = "https://app-build.invalid";
  const version = "2026-07-28";
  const info = { name: "App build", version: "1.0.0" };
  await Promise.all([assertProfile(false), assertProfile(true)]);

  async function assertProfile(modern: boolean) {
    const response = await serveProtocol(
      {
        message: {
          jsonrpc: "2.0",
          id: "x".repeat(32 * 1024),
          method: "resources/read",
          params: {
            uri: mcpAppUri,
            ...(modern && {
              _meta: {
                [PROTOCOL_VERSION_META_KEY]: version,
                [CLIENT_INFO_META_KEY]: info,
                [CLIENT_CAPABILITIES_META_KEY]: {},
              },
            }),
          },
        },
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...(modern && {
            "mcp-protocol-version": version,
            "mcp-method": "resources/read",
            "mcp-name": mcpAppUri,
          }),
        },
        remainingMs: requestBudgetMs,
      },
      {
        html,
        issuer,
        consume: () => {
          throw new Error("App resources are public");
        },
      },
      AbortSignal.timeout(requestBudgetMs),
    );
    const body = response.body.toString("utf8");
    const frame = modern ? body : /^data: (\{.*\})$/mu.exec(body)?.[1];
    if (
      response.status !== 200 ||
      !frame ||
      !isJSONRPCResultResponse(JSON.parse(frame))
    ) {
      throw new Error(
        "MCP App artifact does not fit the supported protocol profile",
      );
    }
  }
}
