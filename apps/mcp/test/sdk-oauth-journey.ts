import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import {
  Client,
  type FetchLike,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";

const preferenceRead = "notifications.preferences.read";
const accountRead = "account.read";

export async function verifySdkOAuthJourney(options: {
  resource: URL;
  clientId: string;
  redirect: string;
  fetch: FetchLike;
  consent: (authorization: URL, scopes: string[]) => Promise<URL>;
}) {
  let authorization: URL | undefined;
  let discovery: OAuthDiscoveryState | undefined;
  let state = "";
  let verifier = "";
  let tokens: StoredOAuthTokens | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: options.redirect,
    clientMetadata: {
      redirect_uris: [options.redirect],
      token_endpoint_auth_method: "none",
    },
    clientInformation: () => ({ client_id: options.clientId }),
    state: () => (state = randomBytes(24).toString("base64url")),
    redirectToAuthorization: (url) => {
      authorization = url;
    },
    saveDiscoveryState: (value) => {
      discovery = value;
    },
    discoveryState: () => discovery,
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    saveTokens: (value) => {
      tokens = value;
    },
    tokens: () => tokens,
  };

  const transport = () =>
    new StreamableHTTPClientTransport(options.resource, {
      authProvider: provider,
      fetch: options.fetch,
    });
  const client = () => new Client({ name: "Runtime smoke", version: "1.0.0" });
  async function completeAuthorization(
    pending: StreamableHTTPClientTransport,
    scopes: string[],
  ) {
    const request = authorization;
    assert(request, "SDK did not start OAuth authorization");
    authorization = undefined;
    assert.equal(request.origin, options.resource.origin);
    assert.equal(request.searchParams.get("resource"), options.resource.href);
    assert.equal(request.searchParams.get("code_challenge_method"), "S256");
    assert.deepEqual(
      new Set(request.searchParams.get("scope")?.split(" ")),
      new Set(scopes),
    );
    const callback = await options.consent(request, scopes);
    assert.equal(callback.searchParams.get("state"), state);
    await pending.finishAuth(callback.searchParams);
    assert.deepEqual(new Set(tokens?.scope?.split(" ")), new Set(scopes));
  }

  const anonymous = client();
  const first = transport();
  try {
    await assert.rejects(anonymous.connect(first), UnauthorizedError);
    assert.equal(discovery?.resourceMetadata?.resource, options.resource.href);
    assert.deepEqual(discovery?.resourceMetadata?.scopes_supported, [
      preferenceRead,
    ]);
    assert.equal(
      discovery?.authorizationServerMetadata?.issuer,
      options.resource.origin,
    );
    await completeAuthorization(first, [preferenceRead]);
  } finally {
    await anonymous.close();
  }

  const authorized = client();
  const session = transport();
  try {
    await authorized.connect(session);
    const listed = await authorized.listTools();
    assert(
      listed.tools.some(({ name }) => name === "get_notification_preferences"),
    );
    const preferences = await authorized.callTool({
      name: "get_notification_preferences",
      arguments: {},
    });
    assert(!preferences.isError);
    const snapshot = preferences.structuredContent;
    assert(snapshot && typeof snapshot === "object" && "canChange" in snapshot);
    assert.equal(snapshot.canChange, false);

    const account = { name: "get_my_account", arguments: {} };
    await assert.rejects(authorized.callTool(account), UnauthorizedError);
    await completeAuthorization(session, [preferenceRead, accountRead]);
    const summary = await authorized.callTool(account);
    assert(!summary.isError);
    const subject = summary.structuredContent;
    assert(subject && typeof subject === "object" && "identifier" in subject);
    assert.equal(typeof subject.identifier, "string");
  } finally {
    await authorized.close();
  }
}
