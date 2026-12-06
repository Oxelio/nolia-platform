import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  auth,
  Client,
  discoverOAuthServerInfo,
  extractResourceMetadataUrl,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { createMcpFastifyApp } from "@modelcontextprotocol/fastify";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { z } from "zod";

import { mountProbe, toolPermissions, viewUri } from "./adapter.mjs";
import {
  browserCoveragePath,
  browserInstrumentation,
  readBrowserCoverage,
  writeBrowserCoverage,
} from "./browser-coverage.mjs";
import {
  clientId,
  permissions,
  redirectUri,
  startFixture,
  writeOnlyClientId,
} from "./fixture.mjs";
import { authorize, refresh, tokenRequest } from "./oauth.mjs";
import { buildView, pilotConfig, servePilotWeb } from "./pilot.mjs";

const source = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const browserPath = process.env["MCP_SPIKE_BROWSER"];
const browserPlugins = browserCoveragePath ? [browserInstrumentation] : [];

function safeResult(result: {
  structuredContent?: unknown;
  isError?: boolean;
}) {
  assert(result.isError !== true, "Expected a confirmed tool result");
  assert(
    result.structuredContent && typeof result.structuredContent === "object",
  );
  return result.structuredContent as Record<string, unknown>;
}

function testOAuthClient() {
  let authorizationUrl: URL | undefined;
  let currentState = "";
  let verifier = "";
  let tokens: Parameters<OAuthClientProvider["saveTokens"]>[0] | undefined;
  let discoveryState:
    | Parameters<NonNullable<OAuthClientProvider["saveDiscoveryState"]>>[0]
    | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: redirectUri,
    clientMetadata: {
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    },
    clientInformation: () => ({
      client_id: clientId,
      token_endpoint_auth_method: "none",
    }),
    state: () => (currentState = randomBytes(24).toString("base64url")),
    redirectToAuthorization: (url) => {
      authorizationUrl = url;
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    saveDiscoveryState: (value) => {
      discoveryState = value;
    },
    discoveryState: () => discoveryState,
    saveTokens: (value) => {
      tokens = value;
    },
    tokens: () => tokens,
  };
  return {
    provider,
    authorization() {
      assert(authorizationUrl, "SDK started browser authorization");
      return authorizationUrl;
    },
    matchesState: (value: string | null) =>
      Boolean(currentState) && value === currentState,
  };
}

await test(
  "existing Fastify, OAuth, PostgreSQL and Redis support the synthetic MCP journey",
  { timeout: 120_000 },
  async (t) => {
    const fixture = await startFixture((close) => t.after(close));
    const { api, server, issuer, resource, other, module, routing } = fixture;
    const html = await buildView(browserPlugins);
    await mountProbe(fixture, html, {
      challengeProfile: "http",
      toolResultDiagnostic: true,
    });
    await api.ready();
    server.on("request", routing);
    const direct = createMcpFastifyApp();
    assert.notEqual(
      direct,
      api,
      "The optional SDK factory creates its own Fastify application",
    );
    await direct.close();

    const suffix = randomBytes(4).toString("hex");
    const email = "private-" + suffix + "@example.test";
    const alice = await fixture.account("fixture-alice-" + suffix, email);
    const bobEmail = "private-bob-" + suffix + "@example.test";
    const bob = await fixture.account(null, bobEmail);
    const discovered = await fetch(
      issuer + "/.well-known/oauth-protected-resource/mcp",
    );
    assert.equal(discovered.status, 200);
    const resourceMetadata = await discovered.json();
    assert.equal(resourceMetadata.resource, resource.uri);
    assert.deepEqual(resourceMetadata.authorization_servers, [issuer]);
    assert.deepEqual(resourceMetadata.scopes_supported, [permissions.read]);
    assert.deepEqual(
      resource.permissions.map(({ code }) => code),
      Object.values(permissions),
    );
    const authorizationMetadata = await (
      await fetch(issuer + "/.well-known/oauth-authorization-server")
    ).json();
    assert.equal(authorizationMetadata.issuer, issuer);
    assert.equal(
      authorizationMetadata.authorization_response_iss_parameter_supported,
      true,
    );
    assert.deepEqual(
      authorizationMetadata.token_endpoint_auth_methods_supported,
      ["none"],
    );
    assert.deepEqual(authorizationMetadata.code_challenge_methods_supported, [
      "S256",
    ]);

    async function raw(name: string, token?: string, origin?: string) {
      return fetch(resource.uri, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token && { authorization: "Bearer " + token }),
          ...(origin && { origin }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: {} },
        }),
      });
    }
    async function connection(token?: string) {
      const client = new Client({
        name: "work-214-text-client",
        version: "0.0.0",
      });
      t.after(() => client.close());
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(issuer + "/spike-tool-result"),
          {
            requestInit: token
              ? { headers: { authorization: "Bearer " + token } }
              : undefined,
          },
        ),
      );
      return client;
    }

    const challenge = await raw("get_notification_preferences");
    assert.equal(challenge.status, 401);
    assert.match(
      challenge.headers.get("www-authenticate") ?? "",
      /scope="notifications\.preferences\.read"/u,
    );
    assert.doesNotMatch(
      challenge.headers.get("www-authenticate") ?? "",
      /error=/u,
    );
    assert.match(
      challenge.headers.get("www-authenticate") ?? "",
      /resource_metadata="https:[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/u,
    );
    const metadataUrl = extractResourceMetadataUrl(challenge);
    assert(
      metadataUrl,
      "The SDK extracts the advertised protected-resource metadata URL",
    );
    const discovery = await discoverOAuthServerInfo(resource.uri, {
      resourceMetadataUrl: metadataUrl,
    });
    assert.equal(discovery.resourceMetadata?.resource, resource.uri);
    assert.equal(discovery.authorizationServerMetadata?.issuer, issuer);
    const discoveryOnly = testOAuthClient();
    assert.equal(
      await auth(discoveryOnly.provider, { serverUrl: resource.uri }),
      "REDIRECT",
    );
    assert.equal(
      discoveryOnly.authorization().searchParams.get("scope"),
      permissions.read,
    );
    assert.equal(
      discoveryOnly.authorization().searchParams.get("resource"),
      resource.uri,
    );
    assert.equal(
      (await raw("get_notification_preferences", "invalid-fixture-token"))
        .status,
      401,
    );
    assert.equal(
      (
        await raw(
          "get_notification_preferences",
          undefined,
          "https://unapproved.example.test",
        )
      ).status,
      403,
    );
    assert.equal(
      (await fetch(resource.uri, { headers: { accept: "text/event-stream" } }))
        .status,
      405,
    );
    const emptyProbe = await fetch(resource.uri, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
    });
    assert.equal(emptyProbe.status, 415);
    await emptyProbe.body?.cancel();

    const anonymous = await connection();
    const rawDescriptors = await fetch(resource.uri, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(rawDescriptors.status, 200);
    const wireTools = z
      .object({
        result: z.object({
          tools: z.array(
            z.looseObject({
              name: z.string(),
              _meta: z.record(z.string(), z.unknown()),
            }),
          ),
        }),
      })
      .parse(await rawDescriptors.json()).result.tools;
    for (const tool of wireTools) {
      const scope = toolPermissions.get(tool.name);
      assert(scope);
      assert.deepEqual(tool._meta["securitySchemes"], [
        { type: "oauth2", scopes: [scope] },
      ]);
      assert.equal(
        tool["securitySchemes"],
        undefined,
        "Pinned SDK emits the nested mirror only",
      );
    }
    const descriptors = await anonymous.listTools();
    assert.deepEqual(
      descriptors.tools
        .map(({ name }) => name)
        .sort((a, b) => a.localeCompare(b)),
      [
        "get_my_account",
        "get_notification_preferences",
        "set_notification_preference",
      ],
    );
    assert(
      descriptors.tools.every(({ _meta }) =>
        Array.isArray(_meta?.["securitySchemes"]),
      ),
    );
    assert.deepEqual(
      descriptors.tools.find(
        ({ name }) => name === "set_notification_preference",
      )?._meta?.["securitySchemes"],
      [{ type: "oauth2", scopes: [permissions.write] }],
    );
    const anonymousAccount = await anonymous.callTool({
      name: "get_my_account",
      arguments: {},
    });
    assert(anonymousAccount.isError);
    assert.match(
      JSON.stringify(anonymousAccount._meta),
      /scope=\\"notifications\.preferences\.read\\"/u,
    );
    assert.doesNotMatch(
      JSON.stringify(anonymousAccount._meta),
      /account\.read|error=/u,
    );
    const staticResource = await anonymous.readResource({ uri: viewUri });
    assert(
      staticResource.contents.some(
        (item) => "text" in item && item.text === html,
      ),
    );
    assert(
      !JSON.stringify(staticResource).includes(email),
      "The static UI has no account data",
    );

    const request = { issuer, resource: resource.uri, sid: alice.sid };
    const all = Object.values(permissions);
    const grant = await authorize({
      ...request,
      requested: all,
      selected: [permissions.read],
    });
    assert(grant);
    assert.equal(grant.scope, permissions.read);
    const partial = await connection(grant.access_token);
    const preferences = safeResult(
      await partial.callTool({
        name: "get_notification_preferences",
        arguments: {},
      }),
    );
    assert.equal(preferences.canChange, false);
    assert.deepEqual(
      preferences.preferences,
      ["email", "slack", "sms"].map((channel) => ({ channel, enabled: true })),
    );
    assert.equal((await raw("get_my_account", grant.access_token)).status, 403);
    const httpUpgrade = await raw(
      "set_notification_preference",
      grant.access_token,
    );
    assert.equal(httpUpgrade.status, 403);
    assert.match(
      httpUpgrade.headers.get("www-authenticate") ?? "",
      /scope="notifications\.preferences\.write", error="insufficient_scope"/u,
    );
    assert.deepEqual(await httpUpgrade.json(), { error: "insufficient_scope" });
    const limited = await partial.callTool({
      name: "get_my_account",
      arguments: {},
    });
    assert(limited.isError);
    assert.match(
      JSON.stringify(limited._meta),
      /mcp\/www_authenticate.*insufficient_scope/u,
    );
    const upgrade = await partial.callTool({
      name: "set_notification_preference",
      arguments: { channel: "email", enabled: false },
    });
    assert(upgrade.isError);
    const upgradeHint = z
      .string()
      .array()
      .parse(upgrade._meta?.["mcp/www_authenticate"])[0];
    const operationScope = upgradeHint?.match(/scope="([^"]+)"/u)?.[1];
    assert.equal(operationScope, permissions.write);
    const requestedUpgrade = [permissions.read, operationScope];
    const upgradedGrant = await authorize({
      ...request,
      requested: requestedUpgrade,
      selected: requestedUpgrade,
    });
    assert(upgradedGrant);
    assert.deepEqual(
      new Set(upgradedGrant.scope.split(" ")),
      new Set(requestedUpgrade),
    );
    assert.equal(
      (await raw("get_my_account", upgradedGrant.access_token)).status,
      403,
    );
    assert.equal(
      await authorize({ ...request, requested: all, selected: null }),
      null,
    );

    const extended = await authorize({
      ...request,
      requested: all,
      selected: all,
    });
    assert(extended);
    assert.deepEqual(new Set(extended.scope.split(" ")), new Set(all));
    assert(
      (await partial.callTool({ name: "get_my_account", arguments: {} }))
        .isError,
      "Old token cannot gain additional permissions",
    );
    const allowed = await connection(extended.access_token);
    const summary = safeResult(
      await allowed.callTool({ name: "get_my_account", arguments: {} }),
    );
    assert.deepEqual(Object.keys(summary).sort(), [
      "creationDate",
      "emailVerified",
      "identifier",
    ]);
    assert.equal(summary.identifier, "fixture-alice-" + suffix);
    assert.equal(summary.emailVerified, true);
    assert(z.iso.date().safeParse(summary.creationDate).success);
    assert(!JSON.stringify(summary).includes(email));
    const foreignInput = await allowed.callTool({
      name: "get_my_account",
      arguments: { accountId: bob.id },
    });
    assert(foreignInput.isError);
    assert(!JSON.stringify(foreignInput).includes(bob.id));
    const malformed = await allowed.callTool({
      name: "set_notification_preference",
      arguments: { channel: "pager", enabled: false },
    });
    assert(malformed.isError);
    assert(!malformed._meta?.["mcp/www_authenticate"]);
    const mutation = {
      name: "set_notification_preference",
      arguments: { channel: "email", enabled: false },
    };
    assert.deepEqual(
      safeResult(await allowed.callTool(mutation)),
      mutation.arguments,
    );
    assert.deepEqual(
      safeResult(await allowed.callTool(mutation)),
      mutation.arguments,
    );

    const rotated = await refresh(issuer, resource.uri, extended.refresh_token);
    assert(
      rotated.refresh_token !== extended.refresh_token,
      "Refresh token rotates",
    );
    const rotatedClient = await connection(rotated.access_token);
    assert.deepEqual(
      safeResult(
        await rotatedClient.callTool({
          name: "get_notification_preferences",
          arguments: {},
        }),
      ).preferences,
      [
        { channel: "email", enabled: false },
        { channel: "slack", enabled: true },
        { channel: "sms", enabled: true },
      ],
    );
    const foreignResource = await authorize({
      issuer,
      resource: other.uri,
      sid: bob.sid,
      requested: all,
      selected: all,
    });
    assert(foreignResource);
    assert.equal(
      (await raw("get_my_account", foreignResource.access_token)).status,
      401,
    );
    const foreignAccount = await authorize({
      ...request,
      sid: bob.sid,
      requested: all,
      selected: all,
    });
    assert(foreignAccount);
    const bobClient = await connection(foreignAccount.access_token);
    const bobSummary = safeResult(
      await bobClient.callTool({ name: "get_my_account", arguments: {} }),
    );
    assert.equal(bobSummary.identifier, "••••@••••");
    assert(!JSON.stringify(bobSummary).includes(bobEmail));
    assert.deepEqual(
      safeResult(
        await bobClient.callTool({
          name: "get_notification_preferences",
          arguments: {},
        }),
      ).preferences,
      preferences.preferences,
    );
    const writeChallenge = await raw("set_notification_preference");
    const writeScope = writeChallenge.headers
      .get("www-authenticate")
      ?.match(/scope="([^"]+)"/u)?.[1];
    assert.equal(writeChallenge.status, 401);
    assert.equal(writeScope, permissions.read);
    const writeOnly = await authorize({
      ...request,
      sid: bob.sid,
      publicId: writeOnlyClientId,
      requested: [permissions.write],
      selected: [permissions.write],
    });
    assert(writeOnly);
    const writeOnlyConnection = await connection(writeOnly.access_token);
    const unsupported = await writeOnlyConnection.callTool({
      name: "get_notification_preferences",
      arguments: {},
    });
    assert(unsupported.isError);
    assert.equal(unsupported._meta?.["mcp/www_authenticate"], undefined);
    const unsupportedHttp = await raw(
      "get_notification_preferences",
      writeOnly.access_token,
    );
    assert.equal(unsupportedHttp.status, 403);
    assert.equal(unsupportedHttp.headers.get("www-authenticate"), null);
    assert.deepEqual(safeResult(await writeOnlyConnection.callTool(mutation)), {
      channel: "email",
      enabled: false,
    });
    await fixture.withFence(async () => {
      const failed = await raw(
        "get_notification_preferences",
        rotated.access_token,
      );
      assert.equal(failed.status, 503, "Dependency lock timeout fails closed");
      assert.equal(failed.headers.get("www-authenticate"), null);
    });

    await t.test(
      "Inspector CLI lists and invokes a text-only tool with a pre-authorized public-client credential",
      async () => {
        const file = join(dirname(fixture.certFile), "inspector-session.json");
        await writeFile(
          file,
          JSON.stringify({
            mcpServers: {
              fixture: {
                type: "http",
                url: resource.uri,
                headers: { Authorization: "Bearer " + rotated.access_token },
              },
            },
          }),
          { mode: 0o600 },
        );
        const invoke = async (method: string, args: string[] = []) => {
          try {
            const result = await promisify(execFile)(
              process.execPath,
              [
                source(
                  "./node_modules/@modelcontextprotocol/inspector/clients/launcher/build/index.js",
                ),
                "--cli",
                "--config",
                file,
                "--server",
                "fixture",
                "--method",
                method,
                "--format",
                "json",
                ...args,
              ],
              {
                env: { ...process.env, NODE_EXTRA_CA_CERTS: fixture.certFile },
                timeout: 20_000,
              },
            );
            const envelope = JSON.parse(result.stdout);
            assert(
              !result.stdout.includes(rotated.access_token),
              "Inspector output is secret-free",
            );
            return envelope;
          } catch (error) {
            const code =
              error && typeof error === "object" && "code" in error
                ? String(error.code)
                : "invalid-output";
            throw new Error(
              "Pinned Inspector CLI did not complete " +
                method +
                " (" +
                code +
                ")",
            );
          }
        };
        assert.match(
          JSON.stringify(await invoke("tools/list")),
          /get_notification_preferences/u,
        );
        const called = await invoke("tools/call", [
          "--tool-name",
          "get_notification_preferences",
        ]);
        assert.match(JSON.stringify(called), /preferences/u);
        assert.match(
          JSON.stringify(called),
          /"channel":"email","enabled":false/u,
        );
      },
    );

    async function withdrawWrite() {
      const grants = await module.iam.delegatedAuthorization.listGrants.execute(
        {
          accountId: alice.id,
        },
      );
      assert(grants.success);
      const target = grants.value.find(
        ({ resourceId }) => resourceId === resource.id,
      );
      assert(target);
      const withdrawal =
        await module.iam.delegatedAuthorization.withdrawPermission.execute({
          accountId: alice.id,
          grantId: target.id,
          permission: permissions.write,
        });
      assert(withdrawal.success && withdrawal.value);
    }

    await t.test(
      "Chromium renders React through the official Apps bridge and sends only explicit changes",
      { skip: !browserPath },
      async () => {
        const browser = await chromium.launch({
          executablePath: browserPath,
          args: ["--ignore-certificate-errors-spki-list=" + fixture.pin],
        });
        try {
          const host = await build({
            entryPoints: [source("./view-host.mts")],
            write: false,
            bundle: true,
            format: "iife",
            plugins: browserPlugins,
          });
          const hostCode = host.outputFiles[0]?.text;
          assert(hostCode);
          async function openView(client: Client) {
            const page = await browser.newPage();
            let changes = 0;
            await page.route("**/*", (route) => route.abort());
            const hostUrl = issuer + "/spike-view-host";
            await page.route(hostUrl, (route) =>
              route.fulfill({
                contentType: "text/html",
                body: "<!doctype html><title>Synthetic MCP Apps host</title>",
              }),
            );
            await page.exposeBinding(
              "invokeFixtureTool",
              ({ frame }, name: string, args: Record<string, unknown>) => {
                assert(
                  frame === page.mainFrame(),
                  "The binding belongs to the test host only",
                );
                if (name === "set_notification_preference") changes += 1;
                return client.callTool({ name, arguments: args });
              },
            );
            await page.goto(hostUrl);
            await page.addScriptTag({ content: hostCode });
            const result = await client.readResource({ uri: viewUri });
            const appContent = result.contents[0];
            assert(appContent && "text" in appContent);
            await page.evaluate(
              (content) => window.mountFixtureView(content),
              appContent.text,
            );
            const frame = page.frameLocator("iframe");
            await frame.getByText("email disabled", { exact: true }).waitFor();
            return { page, frame, changes: () => changes };
          }
          const readOnly = await openView(partial);
          assert.equal(
            await readOnly.frame
              .getByRole("button", { name: "Enable email" })
              .count(),
            0,
          );
          assert.equal(readOnly.changes(), 0);
          const reports = browserCoveragePath
            ? await readBrowserCoverage(
                readOnly.page.locator("html"),
                readOnly.frame.locator("html"),
              )
            : [];
          await readOnly.page.close();
          const writable = await openView(rotatedClient);
          assert.equal(writable.changes(), 0);
          await writable.frame
            .getByRole("button", { name: "Enable email" })
            .click();
          await writable.frame
            .getByText("Preference saved", { exact: true })
            .waitFor();
          await writable.frame
            .getByText("email enabled", { exact: true })
            .waitFor();
          assert.equal(writable.changes(), 1);
          const persisted = safeResult(
            await rotatedClient.callTool({
              name: "get_notification_preferences",
              arguments: {},
            }),
          );
          assert.deepEqual(persisted.preferences, preferences.preferences);
          await writable.frame
            .getByRole("button", { name: "Show account summary" })
            .click();
          await writable.frame
            .getByText("fixture-alice-" + suffix, { exact: true })
            .waitFor();
          await withdrawWrite();
          await writable.frame
            .getByRole("button", { name: "Disable email" })
            .click();
          await writable.frame
            .getByText("Preference could not be changed")
            .waitFor();
          assert.equal(writable.changes(), 2);
          const afterWithdrawal = safeResult(
            await rotatedClient.callTool({
              name: "get_notification_preferences",
              arguments: {},
            }),
          );
          assert.equal(afterWithdrawal.canChange, false);
          assert.deepEqual(afterWithdrawal.preferences, persisted.preferences);
          if (browserCoveragePath)
            reports.push(
              ...(await readBrowserCoverage(
                writable.page.locator("html"),
                writable.frame.locator("html"),
              )),
            );
          await writable.page.close();
          await writeBrowserCoverage(reports);
        } finally {
          await browser.close();
        }
      },
    );

    if (!browserPath) await withdrawWrite();
    const withdrawn = await raw(
      "set_notification_preference",
      rotated.access_token,
    );
    assert.equal(withdrawn.status, 403);
    assert.match(
      withdrawn.headers.get("www-authenticate") ?? "",
      /scope="notifications\.preferences\.write", error="insufficient_scope"/u,
    );
    const revokedWrite = await rotatedClient.callTool(mutation);
    assert(revokedWrite.isError);
    assert.match(JSON.stringify(revokedWrite._meta), /insufficient_scope/u);
    assert.equal(
      (await raw("get_notification_preferences", rotated.access_token)).status,
      200,
    );

    assert(
      (
        await module.iam.delegatedAuthorization.revokeAllGrants.execute({
          accountId: alice.id,
        })
      ).success,
    );
    assert.equal(
      (await raw("get_notification_preferences", rotated.access_token)).status,
      401,
    );
    assert.equal(
      (
        await tokenRequest(issuer, {
          grant_type: "refresh_token",
          resource: resource.uri,
          refresh_token: rotated.refresh_token,
        })
      ).status,
      400,
    );
    const stillAllowed = await raw(
      "get_notification_preferences",
      foreignAccount.access_token,
    );
    assert.equal(stillAllowed.status, 200);
    assert.equal(stillAllowed.headers.get("mcp-session-id"), null);
    await fixture.expireAccessTokens(bob.id);
    assert.equal(
      (await raw("get_notification_preferences", foreignAccount.access_token))
        .status,
      401,
    );

    await t.test(
      "SDK bootstraps through browser consent and requests only the targeted step-up",
      { skip: !browserPath },
      async () => {
        const password = randomBytes(32).toString("base64url") + "-Aa8!";
        const config = pilotConfig.parse({
          issuer,
          listenPort: Number(new URL(issuer).port),
          keyFile: "unused-by-this-smoke-test",
          certFile: fixture.certFile,
          challengeProfile: "http",
          clients: [{ publicId: clientId, callback: redirectUri }],
          accounts: ["mcp-pilot-alice", "mcp-pilot-bob"].map((username) => ({
            username,
            password,
          })),
        });
        assert(
          !pilotConfig.safeParse({ ...config, issuer: "http://example.test" })
            .success,
        );
        assert.equal(
          pilotConfig.parse({ ...config, challengeProfile: "tool-result" })
            .challengeProfile,
          "tool-result",
        );
        assert(
          !pilotConfig.safeParse({ ...config, challengeProfile: "auto" })
            .success,
        );
        server.off("request", routing);
        await servePilotWeb(
          fixture,
          new URL("../../../.env.mcp-pilot/web/", import.meta.url),
          config.accounts,
        );
        const blocked = await fetch(issuer + "/v1/iam/signup", {
          method: "POST",
        });
        assert.equal(blocked.status, 404);
        assert.equal((await fetch(metadataUrl)).status, 200);
        const captured = testOAuthClient();
        const transport = new StreamableHTTPClientTransport(
          new URL(resource.uri),
          { authProvider: captured.provider },
        );
        const probe = new Client({
          name: "synthetic-browser-oauth",
          version: "0.0.0",
        });
        t.after(() => probe.close());
        await assert.rejects(probe.connect(transport), UnauthorizedError);
        const authorizationUrl = captured.authorization();
        assert.equal(
          authorizationUrl.searchParams.get("scope"),
          permissions.read,
        );
        assert.equal(
          authorizationUrl.searchParams.get("resource"),
          resource.uri,
        );
        assert.equal(
          authorizationUrl.searchParams.get("code_challenge_method"),
          "S256",
        );
        const browser = await chromium.launch({
          executablePath: browserPath,
          args: ["--ignore-certificate-errors-spki-list=" + fixture.pin],
        });
        try {
          const page = await browser.newPage({ locale: "en-US" });
          await page.route(redirectUri + "?*", (route) =>
            route.fulfill({ body: "Synthetic callback" }),
          );
          await page.goto(authorizationUrl.href);
          await page.locator('[name="loginValue"]').waitFor();
          await page
            .locator('select[name="loginKind"]')
            .selectOption("username");
          await page.locator('[name="loginValue"]').fill("mcp-pilot-alice");
          await page.locator('[name="password"]').fill(password);
          await page.locator('form button[type="submit"]').click();
          await page
            .getByRole("button", {
              name: /continue to permissions|continuer vers les autorisations/iu,
            })
            .click();
          const allow = page.getByRole("button", {
            name: /allow access|autoriser l’accès/iu,
          });
          await allow.waitFor();
          assert.equal(
            await page.getByRole("checkbox").count(),
            0,
            "No unrelated optional permission is presented",
          );
          await allow.click();
          await page.getByText("Synthetic callback").waitFor();
          const callback = new URL(page.url());
          assert(
            captured.matchesState(callback.searchParams.get("state")),
            "Callback state matches",
          );
          assert(
            callback.searchParams.get("iss") === issuer,
            "Callback issuer matches",
          );
          assert(
            callback.searchParams.has("code"),
            "The browser returned an authorization code",
          );
          await transport.finishAuth(callback.searchParams);
          assert.equal(
            (await captured.provider.tokens())?.scope,
            permissions.read,
          );
          await probe.connect(
            new StreamableHTTPClientTransport(new URL(resource.uri), {
              authProvider: captured.provider,
            }),
          );
          assert.equal(
            safeResult(
              await probe.callTool({
                name: "get_notification_preferences",
                arguments: {},
              }),
            ).canChange,
            false,
          );
          await assert.rejects(
            probe.callTool({ name: "get_my_account", arguments: {} }),
            UnauthorizedError,
          );
          const extension = captured.authorization();
          assert.deepEqual(
            new Set(extension.searchParams.get("scope")?.split(" ")),
            new Set([permissions.read, permissions.account]),
          );
        } finally {
          await browser.close();
        }
      },
    );
  },
);
