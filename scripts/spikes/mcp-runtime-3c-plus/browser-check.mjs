import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const apiDirectory = new URL("../../../apps/api/", import.meta.url);
const requireApi = createRequire(new URL("package.json", apiDirectory));
const hostUrl = "http://synthetic-mcp-host.test/";

async function buildHostBridge() {
  const { build } = requireApi("esbuild");
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(apiDirectory),
      contents: `
        import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
        import { ProtocolError } from "@modelcontextprotocol/client";

        window.mountView = async ({ html, initial }) => {
          const iframe = document.createElement("iframe");
          iframe.sandbox.add("allow-scripts");
          iframe.title = "Architecture Web";
          document.body.append(iframe);
          const peer = iframe.contentWindow;
          const bridge = new AppBridge(
            null,
            { name: "Synthetic host", version: "1.0.0" },
            { serverTools: {} },
            { hostContext: { locale: "en" } },
          );
          bridge.oncalltool = async ({ name, arguments: args }) => {
            const response = await window.callCandidateTool({ name, arguments: args });
            if (response.error) {
              throw new ProtocolError(response.error.code, response.error.message);
            }
            return response.result;
          };
          bridge.oninitialized = async () => {
            await bridge.sendToolInput({ arguments: {} });
            await bridge.sendToolResult(initial);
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
  assert.equal(outputFiles.length, 1);
  return outputFiles[0].text;
}

export async function verifyBuiltApp({ html, initial, callTool }) {
  const executablePath = process.env.MCP_APP_BROWSER;
  assert.ok(
    executablePath,
    "MCP_APP_BROWSER must point to a Chromium executable",
  );
  const { chromium } = requireApi("playwright-core");
  const bridge = await buildHostBridge();
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(5_000);
    const unwantedRequests = [];
    await page.route("**/*", (route) => {
      if (
        route.request().url() === hostUrl &&
        route.request().isNavigationRequest()
      ) {
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>Synthetic MCP host</title>",
        });
      }
      unwantedRequests.push(route.request().url());
      return route.abort();
    });

    const writes = [];
    const desired = {
      name: "set_notification_preference",
      arguments: { channel: "email", enabled: false },
    };
    await page.exposeBinding("callCandidateTool", async ({ frame }, params) => {
      assert.equal(frame, page.mainFrame());
      assert.deepEqual(params, desired);
      writes.push(params);
      return callTool(params);
    });

    await page.goto(hostUrl);
    await page.addScriptTag({ content: bridge });
    await page.evaluate((data) => globalThis.mountView(data), {
      html,
      initial,
    });
    assert.equal(
      await page.locator("iframe").getAttribute("sandbox"),
      "allow-scripts",
    );

    const view = page.frameLocator("iframe");
    const email = view.getByRole("listitem").filter({ hasText: "Email" });
    await email.getByText("Email — Enabled").waitFor();
    assert.deepEqual(writes, []);

    await view.getByRole("button", { name: "Disable Email" }).press("Enter");
    await view.getByText("Preference change confirmed.").waitFor();
    await email.getByText("Email — Disabled").waitFor();
    await view.getByRole("button", { name: "Enable Email" }).waitFor();
    assert.deepEqual(writes, [desired]);
    assert.deepEqual(unwantedRequests, []);
  } finally {
    await browser.close();
  }
}
