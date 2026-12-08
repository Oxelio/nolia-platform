import {
  appUri,
  legacy,
  modern,
  modernMeta,
  sdk,
  sdkServer,
  summarize,
  wireHeaders,
  wireRequest,
} from "./profile.mjs";

const publicMethods = Object.freeze({
  "server/discover": "DiscoverRequest",
  "tools/list": "ListToolsRequest",
  "resources/list": "ListResourcesRequest",
  "resources/read": "ReadResourceRequest",
  ping: "PingRequest",
});

// Generate templates from a trusted SDK registration at startup in this
// experiment. A real design could generate the immutable catalog at build time.
// The SDK handler is closed before the first external request uses the templates.
export async function compileReplies(html) {
  const control = sdk.createMcpHandler(() => sdkServer(undefined, html), {
    keepAliveMs: 0,
  });
  const table = new Map();
  try {
    for (const version of [legacy, modern]) {
      for (const method of Object.keys(publicMethods)) {
        if (method === "server/discover" && version === legacy) continue;
        const params = {
          ...(method === "resources/read" ? { uri: appUri } : {}),
          ...(version === modern ? { _meta: modernMeta() } : {}),
        };
        const req = wireRequest(
          { jsonrpc: "2.0", id: 0, method, params },
          version,
        );
        const { type, status, packets } = await summarize(
          await control.fetch(req),
        );
        if (packets.length !== 1)
          throw new Error("Unrecognized trusted output template");
        table.set(`${version}/${method}`, { type, status, packet: packets[0] });
      }
    }
    return table;
  } finally {
    await control.close();
  }
}

function frame({ type, status, packet }, id) {
  const correlated = { ...packet, id };
  if (type !== "text/event-stream")
    return Response.json(correlated, { status });
  return new Response(
    `event: message\ndata: ${sdk.serializeMessage(correlated)}\n\n`,
    {
      status,
      headers: { "content-type": type },
    },
  );
}

function malformed(id = null) {
  return Response.json(
    { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid request" } },
    { status: 400 },
  );
}

export function finiteReplies(table, capabilities, identity) {
  return async (request) => {
    const body = await request.json();
    const headers = wireHeaders(request.headers);
    const routed = sdk.classifyInboundRequest({
      httpMethod: request.method,
      body,
      ...headers,
    });
    if (routed.kind === "reject") return malformed(body.id);
    if (sdk.isInitializedNotification(body) && routed.kind === "legacy")
      return new Response(null, { status: 202 });
    if (!sdk.isJSONRPCRequest(body)) return malformed();
    if (routed.kind === "legacy") {
      if (
        headers.mcpNameHeader !== undefined ||
        (headers.mcpMethodHeader !== undefined &&
          headers.mcpMethodHeader !== body.method)
      )
        return malformed(body.id);
      if (sdk.isInitializeRequest(body)) {
        const requested = body.params.protocolVersion;
        const protocolVersion = sdk.SUPPORTED_PROTOCOL_VERSIONS.includes(
          requested,
        )
          ? requested
          : legacy;
        return frame(
          {
            type: "text/event-stream",
            status: 200,
            packet: {
              jsonrpc: "2.0",
              result: { protocolVersion, capabilities, serverInfo: identity },
            },
          },
          body.id,
        );
      }
      if (
        headers.protocolVersionHeader &&
        !sdk.SUPPORTED_PROTOCOL_VERSIONS.includes(headers.protocolVersionHeader)
      )
        return malformed(body.id);
    } else {
      if (
        routed.classification.revision !== modern ||
        headers.protocolVersionHeader !== modern ||
        headers.mcpMethodHeader !== body.method ||
        (body.method === "resources/read" && headers.mcpNameHeader !== appUri)
      )
        return malformed(body.id);
    }
    const type = publicMethods[body.method];
    if (
      !Object.hasOwn(publicMethods, body.method) ||
      !sdk.isSpecType[type](body) ||
      body.params?.cursor !== undefined ||
      (body.method === "resources/read" && body.params?.uri !== appUri)
    )
      return malformed(body.id);
    const template = table.get(
      `${routed.kind === "modern" ? modern : legacy}/${body.method}`,
    );
    return template ? frame(template, body.id) : malformed(body.id);
  };
}
