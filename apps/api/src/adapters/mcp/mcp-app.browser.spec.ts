import { DelegatedAdmissionErrors } from "@architecture/iam/application";
import { mcpPath } from "@architecture/mcp-resource";
import {
  type CallToolResult,
  isCallToolResult,
} from "@modelcontextprotocol/server";
import { build } from "esbuild";
import Fastify from "fastify";
import { chromium } from "playwright-core";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import { buildMcpRoutes } from "./mcp.routes.js";
import { loadMcpApp, mcpAppUri } from "./mcp-app-resource.js";
import type { McpAdmit } from "./mcp-authorization.js";
import { buildMcpTools } from "./mcp-tools.js";

const executablePath = process.env["MCP_APP_BROWSER"];
const hostUrl = "http://synthetic-mcp-host.test/";
const issuer = "https://synthetic-mcp-issuer.test";
const credential = "host-side-synthetic-token";
const permissions = {
  read: "notifications.preferences.read",
  write: "notifications.preferences.write",
  account: "account.read",
};

async function browserHostScript() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
        import { ProtocolError } from "@modelcontextprotocol/client";
        window.mountView = async (html, result) => {
          const iframe = document.createElement("iframe");
          iframe.sandbox.add("allow-scripts");
          iframe.title = "Architecture Web";
          document.body.prepend(iframe);
          const peer = iframe.contentWindow;
          const bridge = new AppBridge(null, { name: "Local host", version: "1.0.0" },
            { serverTools: {} }, { hostContext: { locale: "en" } });
          bridge.oncalltool = async ({ name, arguments: args }) => {
            const response = await window.callFixtureTool({ name, arguments: args });
            if (response.error) throw new ProtocolError(response.error.code, response.error.message);
            return response.result;
          };
          bridge.oninitialized = () => {
            window.deliverInitialResult = async () => {
              await bridge.sendToolInput({ arguments: {} });
              await bridge.sendToolResult(result);
            };
            void window.deliverInitialResult();
          };
          await bridge.connect(new PostMessageTransport(peer, peer));
          iframe.srcdoc = html;
        };
      `,
    },
    platform: "browser",
    format: "iife",
    bundle: true,
    write: false,
  });
  return outputFiles[0]?.text ?? "";
}

const envelope = z.object({
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
const htmlResult = z.object({
  contents: z.array(z.object({ text: z.string() })).length(1),
});
const toolParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});
type ToolParams = z.infer<typeof toolParams>;

function asToolResult(value: unknown): CallToolResult {
  if (!isCallToolResult(value)) {
    throw new Error("Expected a tool result");
  }
  return value;
}

it.runIf(Boolean(executablePath))(
  "runs the bundled view in a sandboxed Chromium frame over the official bridge and production MCP routes",
  async () => {
    const app = Fastify();
    const browser = await chromium.launch(
      executablePath ? { executablePath } : {},
    );
    try {
      let canWrite = false;
      let emailEnabled = true;
      let dropWriteResponse = false;
      let pendingWrite: Promise<void> | undefined;
      let pendingRead: Promise<void> | undefined;
      const admit = vi.fn<McpAdmit>(async (input) => {
        expect(input.token).toBe(credential);
        if (input.permission === permissions.write && !canWrite) {
          return {
            success: false,
            error: DelegatedAdmissionErrors.insufficientPermission,
          };
        }
        return {
          success: true,
          value: {
            accountId: "internal-fixture-id",
            advisoryPermissionGranted: canWrite,
          },
        };
      });
      const update = vi.fn(async ({ actorUserId, channel, enabled }) => {
        expect(actorUserId).toBe("internal-fixture-id");
        expect(channel).toBe("email");
        emailEnabled = enabled;
        return { success: true as const, value: undefined };
      });
      const tools = buildMcpTools(
        {
          execute: async () => ({
            success: true,
            value: {
              userId: "internal-fixture-id",
              email: "private@example.test",
              isEmailVerified: true,
              createdAt: "2026-11-28T16:00:00.000Z",
              updatedAt: "2026-11-29T16:00:00.000Z",
              role: "admin",
              loginIdentifiers: [],
            },
          }),
        },
        {
          getPreferences: {
            execute: async () => ({
              success: true,
              value: [{ channel: "email", enabled: emailEnabled }],
            }),
          },
          updatePreference: { execute: update },
        },
      );
      await app.register(
        buildMcpRoutes(
          {
            issuer,
            host: new URL(issuer).host,
            resourceUri: issuer + mcpPath,
            isTrustedProxy: (address) => address === "127.0.0.1",
          },
          admit,
          2_000,
          tools,
          await loadMcpApp(),
        ),
      );

      async function post(
        method: string,
        params: unknown,
        protectedCall = false,
      ) {
        const response = await app.inject({
          method: "POST",
          url: mcpPath,
          remoteAddress: "127.0.0.1",
          headers: {
            host: new URL(issuer).host,
            "x-forwarded-proto": "https",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(protectedCall && { authorization: `Bearer ${credential}` }),
          },
          payload: { jsonrpc: "2.0", id: 1, method, params },
        });
        const body: unknown = JSON.parse(
          /^data: (\{.*\})$/mu.exec(response.body)?.[1] ?? response.body,
        );
        return { status: response.statusCode, ...envelope.parse(body) };
      }
      const initial = await post(
        "tools/call",
        { name: "get_notification_preferences", arguments: {} },
        true,
      );
      const resource = await post("resources/read", { uri: mcpAppUri });
      const html = htmlResult.parse(resource.result).contents[0]?.text;
      expect(html).toBeDefined();
      const page = await browser.newPage();
      const networkRequests: string[] = [];
      await page.route("**/*", (route) => {
        if (route.request().url() === hostUrl) {
          return route.fulfill({
            contentType: "text/html",
            body: "<!doctype html><title>Local synthetic MCP host</title><button>Host control</button>",
          });
        }
        networkRequests.push(route.request().url());
        return route.abort();
      });
      const viewCalls: ToolParams[] = [];
      await page.exposeBinding(
        "callFixtureTool",
        async ({ frame }, input: unknown) => {
          expect(frame).toBe(page.mainFrame());
          const params = toolParams.parse(input);
          viewCalls.push(params);
          if (params.name === "set_notification_preference") {
            await pendingWrite;
          }
          if (params.name === "get_notification_preferences") {
            await pendingRead;
          }
          const response = await post("tools/call", params, true);
          if (
            dropWriteResponse &&
            params.name === "set_notification_preference"
          ) {
            expect(response.status).toBe(200);
            return {
              error: {
                code: -32603,
                message: "Synthetic response lost after dispatch",
              },
            };
          }
          return response;
        },
      );
      await page.goto(hostUrl);
      await page.addScriptTag({ content: await browserHostScript() });
      await page.evaluate(
        ({ html, result }) => {
          const host = window as unknown as {
            mountView(html: string, result: CallToolResult): Promise<void>;
          };
          return host.mountView(html, result);
        },
        { html: html ?? "", result: asToolResult(initial.result) },
      );

      const view = page.frameLocator("iframe");
      const read = view.getByRole("button", {
        name: "Read current preferences",
      });
      const status = view.getByRole("status");
      const email = view.getByRole("listitem").filter({ hasText: "Email" });
      const disableSlack = view.getByRole("button", { name: "Disable Slack" });
      const focusedControl = () =>
        view.locator("body").evaluate((body) => {
          const active = body.ownerDocument.activeElement;
          return active === body ? "BODY" : active?.textContent;
        });
      await view.getByText(/These preferences are read-only/u).waitFor();
      expect(await email.textContent()).toContain("Email — Enabled");
      expect(
        await view.getByRole("button", { name: "Disable Email" }).count(),
      ).toBe(0);
      expect(viewCalls).toEqual([]);

      await view
        .getByRole("button", { name: "Show account summary" })
        .press("Enter");
      await view.getByText("••••@••••").waitFor();
      const account = view.getByRole("heading", { name: "Account summary" });
      await expect
        .poll(() => account.evaluate((el) => el.matches(":focus-visible")))
        .toBe(true);
      await page.keyboard.press("Tab");
      await read.and(view.locator(":focus")).waitFor();
      const text = await view.locator("main").innerText();
      expect(text).toContain("2026-11-28");
      expect(text).toContain("Verified");
      for (const privateValue of [
        credential,
        "private@example.test",
        "internal-fixture-id",
      ]) {
        expect(text).not.toContain(privateValue);
        expect(html).not.toContain(privateValue);
      }

      canWrite = true;
      await page.keyboard.press("Enter");
      const disableEmail = view.getByRole("button", { name: "Disable Email" });
      await disableEmail.waitFor();
      await read.and(view.locator(":focus")).waitFor();
      canWrite = false;
      const refusedWrite = Promise.withResolvers<undefined>();
      pendingWrite = refusedWrite.promise;
      await disableEmail.press("Enter");
      try {
        await expect
          .poll(() => status.textContent())
          .toBe("Waiting for the operation…");
        await page.keyboard.press("Tab");
        await disableSlack.and(view.locator(":focus")).waitFor();
      } finally {
        refusedWrite.resolve(undefined);
      }
      await expect
        .poll(() => status.textContent())
        .toBe("The current connection does not allow this operation.");
      expect(update).not.toHaveBeenCalled();
      expect(admit.mock.calls.at(-1)?.[0].permission).toBe(permissions.write);
      expect(await disableEmail.count()).toBe(0);
      expect
        .soft(await focusedControl(), "focus after write refusal")
        .toBe("Read current preferences");

      canWrite = true;
      await read.press("Enter");
      const write = Promise.withResolvers<undefined>();
      pendingWrite = write.promise;
      await disableEmail.press("Enter");
      try {
        await expect
          .poll(() => status.textContent())
          .toBe("Waiting for the operation…");
        await disableEmail
          .and(view.locator(":focus"))
          .waitFor({ timeout: 2_000 });
        await page.keyboard.press("Enter");
        expect(update).not.toHaveBeenCalled();
      } finally {
        write.resolve(undefined);
      }
      await expect
        .poll(() => status.textContent())
        .toBe("Preference change confirmed.");
      const enableEmail = view.getByRole("button", { name: "Enable Email" });
      await enableEmail.and(view.locator(":focus")).waitFor();
      expect(await email.textContent()).toContain("Email — Disabled");
      expect(update).toHaveBeenCalledExactlyOnceWith({
        actorUserId: "internal-fixture-id",
        channel: "email",
        enabled: false,
      });
      expect(
        asToolResult(
          (
            await post(
              "tools/call",
              { name: "get_notification_preferences", arguments: {} },
              true,
            )
          ).result,
        ).structuredContent,
      ).toMatchObject({
        preferences: [
          { channel: "email", enabled: false },
          { channel: "slack", enabled: true },
          { channel: "sms", enabled: true },
        ],
      });

      dropWriteResponse = true;
      const uncertainWrite = Promise.withResolvers<undefined>();
      pendingWrite = uncertainWrite.promise;
      await page.keyboard.press("Space");
      try {
        await expect
          .poll(() => status.textContent())
          .toBe("Waiting for the operation…");
        await page.keyboard.press("Tab");
        await disableSlack.and(view.locator(":focus")).waitFor();
      } finally {
        uncertainWrite.resolve(undefined);
      }
      await view.getByRole("alert").waitFor();
      expect
        .soft(await focusedControl(), "focus after uncertain write")
        .toBe("Read current preferences");
      expect(await status.textContent()).not.toContain("confirmed");
      expect(update).toHaveBeenCalledTimes(2);
      expect(
        await view.getByRole("button", { name: "Disable Email" }).count(),
      ).toBe(0);
      await read.press("Enter");
      await expect.poll(() => email.textContent()).toContain("Email — Enabled");
      await read.and(view.locator(":focus")).waitFor();
      expect(await view.getByRole("alert").count()).toBe(0);
      expect(update).toHaveBeenCalledTimes(2);
      expect(viewCalls.map(({ name }) => name)).toEqual([
        "get_my_account",
        "get_notification_preferences",
        "set_notification_preference",
        "get_notification_preferences",
        "set_notification_preference",
        "set_notification_preference",
        "get_notification_preferences",
      ]);

      dropWriteResponse = false;
      const staleWrite = Promise.withResolvers<undefined>();
      pendingWrite = staleWrite.promise;
      canWrite = false;
      await disableEmail.press("Enter");
      const hostControl = page.getByRole("button", { name: "Host control" });
      try {
        await expect
          .poll(() => status.textContent())
          .toBe("Waiting for the operation…");
        // Email → Slack → SMS → read → the next control outside the iframe.
        for (let count = 0; count < 4; count++) {
          await page.keyboard.press("Tab");
        }
        await hostControl.and(page.locator(":focus")).waitFor();
      } finally {
        staleWrite.resolve(undefined);
      }
      await expect
        .poll(() => status.textContent())
        .toBe("The current connection does not allow this operation.");
      await hostControl.and(page.locator(":focus")).waitFor();
      expect(await disableEmail.count()).toBe(0);
      expect(update).toHaveBeenCalledTimes(2);

      canWrite = true;
      await read.press("Enter");
      await disableEmail.waitFor();
      const disableSms = view.getByRole("button", { name: "Disable SMS" });
      for (const [writable, expectedFocus] of [
        [true, "Disable SMS"],
        [false, "Read current preferences"],
      ] as const) {
        const snapshot = Promise.withResolvers<undefined>();
        pendingRead = snapshot.promise;
        canWrite = writable;
        await read.press("Enter");
        try {
          await expect
            .poll(() => status.textContent())
            .toBe("Waiting for the operation…");
          await page.keyboard.press("Shift+Tab");
          await disableSms.and(view.locator(":focus")).waitFor();
        } finally {
          snapshot.resolve(undefined);
        }
        await expect
          .poll(() => status.textContent())
          .toBe("Current preferences retrieved.");
        expect
          .soft(
            await focusedControl(),
            `focus after read with write=${writable}`,
          )
          .toBe(expectedFocus);
      }
      await view.getByText(/These preferences are read-only/u).waitFor();
      expect(await disableSms.count()).toBe(0);
      expect(update).toHaveBeenCalledTimes(2);
      expect(
        await view.locator("html").evaluate(async () => {
          try {
            await fetch("http://synthetic-network-canary.test/");
            return true;
          } catch {
            return false;
          }
        }),
      ).toBe(false);
      expect(networkRequests).toEqual([]);
    } finally {
      await Promise.all([browser.close(), app.close()]);
    }
  },
  30_000,
);
