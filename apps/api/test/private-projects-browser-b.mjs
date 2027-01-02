/** Browser for B only: real built Nolia UI and production Project routes; synthetic IAM session
 * resolver, as in A's isolated fixture. No change to Core browser fixture or its guards. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join, resolve, extname, sep } from "node:path";
import Fastify from "fastify";
import {
  repositoryRoot,
  requireFixtureDirectory,
} from "../../../scripts/private-projects/fixture-runtime.mjs";

async function ephemeralPort() {
  const server = createServer();
  const port = await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => ok(server.address().port));
  });
  await new Promise((ok, fail) =>
    server.close((error) => (error ? fail(error) : ok())),
  );
  return port;
}
const execute = (binary, args, options) =>
  execFileSync(binary, args, { stdio: "ignore", timeout: 120_000, ...options });
export async function witnessBrowserB({
  fixture,
  client,
  webFactory,
  A,
  B,
  admin,
  P,
  first,
  second,
  title,
  heartbeat,
  withdraw,
  restoreGrant,
}) {
  assert.equal(process.platform, "linux");
  const dir = requireFixtureDirectory(fixture),
    home = join(dir, "browser"),
    dist = join(dir, "web");
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(join(home, ".pki"), { mode: 0o700 });
  mkdirSync(join(home, ".pki", "nssdb"), { mode: 0o700 });
  const key = join(home, "key.pem"),
    cert = join(home, "cert.pem"),
    nss = "sql:" + join(home, ".pki", "nssdb");
  const env = { PATH: "/usr/bin:/bin", HOME: home };
  execute(
    "/usr/bin/openssl",
    [
      "req",
      "-new",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { env },
  );
  execute("/usr/bin/certutil", ["-N", "-d", nss, "--empty-password"], { env });
  execute(
    "/usr/bin/certutil",
    ["-A", "-d", nss, "-t", "C,,", "-n", "Disposable Nolia B", "-i", cert],
    { env },
  );
  const webPath = join(repositoryRoot, "apps", "web");
  execute(
    process.execPath,
    [
      join(webPath, "node_modules", "vite", "bin", "vite.js"),
      "build",
      "--outDir",
      dist,
    ],
    { cwd: webPath, env: { ...env, VITE_NOLIA_PROJECT_QUALIFICATION: "1" } },
  );
  const port = await ephemeralPort(),
    origin = "https://localhost:" + port;
  const app = Fastify({
    https: { key: readFileSync(key), cert: readFileSync(cert) },
    logger: false,
  });
  const require = createRequire(
    join(repositoryRoot, "tests", "e2e", "package.json"),
  );
  const { chromium } = require("@playwright/test");
  const executablePath = ["/usr/bin/google-chrome", "/usr/bin/chromium"].find(
    existsSync,
  );
  assert.ok(executablePath, "Installed Chromium is required for B");
  let browser;
  try {
    await webFactory(app, origin, client);
    app.get("/*", async (req, reply) => {
      const url = new URL(req.url, origin);
      const path = url.pathname.startsWith("/assets/")
        ? resolve(dist, url.pathname.slice(1))
        : url.pathname === "/favicon.svg"
          ? join(dist, "favicon.svg")
          : url.pathname === "/ai/projects"
            ? join(dist, "index.html")
            : null;
      if (
        !path ||
        !path.startsWith(dist + sep) ||
        !existsSync(path) ||
        !statSync(path).isFile()
      )
        return reply.code(404).send();
      const mime = {
        ".html": "text/html",
        ".css": "text/css",
        ".js": "application/javascript",
        ".svg": "image/svg+xml",
      }[extname(path)];
      if (!mime) return reply.code(404).send();
      return reply
        .header("Cache-Control", "no-store")
        .type(mime)
        .send(readFileSync(path));
    });
    await app.listen({ host: "127.0.0.1", port });
    browser = await chromium.launch({
      executablePath,
      chromiumSandbox: true,
      headless: true,
      env,
    });
    async function context(actor) {
      const ctx = await browser.newContext({
        locale: "en-US",
        ignoreHTTPSErrors: false,
      });
      await ctx.addCookies([
        {
          name: "sid",
          value: actor,
          url: origin,
          secure: true,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const attempts = [];
      await ctx.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (
          url.origin !== origin &&
          url.protocol !== "blob:" &&
          url.protocol !== "data:"
        ) {
          attempts.push(url.origin);
          return route.abort();
        }
        return route.continue();
      });
      const page = await ctx.newPage(),
        result = await page.goto(origin + "/ai/projects");
      assert.equal(result.status(), 200);
      assert.ok(await result.securityDetails());
      await page.getByText("My private projects", { exact: true }).waitFor();
      return { ctx, page, attempts };
    }
    await heartbeat();
    const reader = await context(B);
    const imageRequests = new Map(),
      activeAssets = new Set();
    let maxAssets = 0,
      transient = 0;
    function asset(request) {
      if (!request.url().endsWith("/read") || request.method() !== "POST") {
        return null;
      }
      const query = request.postDataJSON();
      return query.kind === "file" && query.path.endsWith(".png")
        ? query.path
        : null;
    }
    reader.ctx.on("request", (request) => {
      const path = asset(request);
      if (!path) return;
      activeAssets.add(request);
      imageRequests.set(path, (imageRequests.get(path) ?? 0) + 1);
      maxAssets = Math.max(maxAssets, activeAssets.size);
    });
    for (const event of ["requestfinished", "requestfailed"]) {
      reader.ctx.on(event, (request) => activeAssets.delete(request));
    }
    await reader.ctx.route("**/v1/me/projects/*/read", (route) => {
      if (asset(route.request()) === "docs/transient.png") {
        transient++;
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "project.unavailable" } }),
        });
      }
      return route.fallback();
    });
    await reader.page
      .getByRole("button", { name: P.name, exact: true })
      .click();
    await reader.page
      .getByRole("button", { name: "docs/", exact: true })
      .first()
      .click();
    await reader.page
      .getByRole("button", { name: "nested/", exact: true })
      .click();
    await reader.page.getByText("Stable reference", { exact: true }).click();
    const directoryReference = await reader.page
      .getByLabel("Current reference")
      .inputValue();
    await reader.page.getByLabel("Open reference").fill(directoryReference);
    await reader.page
      .getByRole("button", { name: "Open", exact: true })
      .click();
    const transientWitness = reader.page.waitForResponse(
      (response) =>
        asset(response.request()) === "docs/transient.png" &&
        response.status() === 503,
    );
    await reader.page
      .getByRole("button", { name: "guide.md", exact: true })
      .click();
    await reader.page
      .getByRole("heading", { name: "Nested guide revision 2" })
      .waitFor();
    await reader.page.getByRole("img", { name: "Local pixel" }).waitFor();
    await reader.page.waitForFunction(() =>
      Array.from(globalThis.document.images).some(
        (img) =>
          img.alt === "Local pixel" && img.complete && img.naturalWidth === 1,
      ),
    );
    for (let i = 0; i < 6; i++)
      await reader.page
        .getByRole("img", { name: "Pixel " + i, exact: true })
        .waitFor();
    await reader.page.getByRole("img", { name: "Repeated pixel" }).waitFor();
    await reader.page.waitForFunction(() =>
      Array.from(globalThis.document.images)
        .filter(
          (img) =>
            img.alt === "Local pixel" ||
            img.alt.startsWith("Pixel ") ||
            img.alt === "Repeated pixel",
        )
        .every((img) => img.complete && img.naturalWidth === 1),
    );
    await reader.page.getByText("Temporary image", { exact: true }).waitFor();
    assert.equal(
      await reader.page.getByRole("img", { name: "Temporary image" }).count(),
      0,
    );
    await transientWitness;
    assert.equal(transient, 1);
    assert.equal(imageRequests.get("docs/pixel-0.png"), 1);
    assert.ok(
      maxAssets <= 4 && imageRequests.size >= 8,
      "Document must use bounded deduplicated asset requests",
    );
    console.log(
      "PASS B browser: seven distinct ordinary local images, in-flight duplicate deduplicated, transient synthetic 503 affects only its own image",
    );
    await reader.page.getByRole("img", { name: "Mermaid diagram" }).waitFor();
    await reader.page.getByText("click A callback", { exact: false }).waitFor();
    assert.equal(
      await reader.page.evaluate(() => Boolean(globalThis.fixtureCallback)),
      false,
    );
    assert.ok((await reader.page.locator("body").innerText()).includes(second));
    await heartbeat();
    const fileReference = await reader.page
      .getByLabel("Current reference")
      .inputValue();
    await reader.page
      .getByRole("button", { name: "Parent folder", exact: true })
      .click();
    await reader.page
      .getByRole("button", { name: "guide.md", exact: true })
      .waitFor();
    await reader.page.getByLabel("Open reference").fill(fileReference);
    await reader.page
      .getByRole("button", { name: "Open", exact: true })
      .click();
    await reader.page
      .getByRole("heading", { name: "Nested guide revision 2" })
      .waitFor();
    console.log(
      "PASS B browser: copied nested directory and file references reopen at exact selected revision",
    );
    await reader.page
      .getByRole("button", { name: "Next chapter", exact: true })
      .click();
    await reader.page.getByRole("heading", { name: "Next chapter" }).waitFor();
    await heartbeat();
    await reader.page
      .getByRole("button", { name: "History", exact: true })
      .click();
    await heartbeat();
    await reader.page
      .getByRole("button", { name: new RegExp(first.slice(0, 12)) })
      .click();
    await reader.page
      .getByRole("button", { name: "docs/", exact: true })
      .first()
      .click();
    await reader.page
      .getByRole("button", { name: "nested/", exact: true })
      .click();
    await reader.page
      .getByRole("button", { name: "guide.md", exact: true })
      .click();
    await reader.page.getByRole("heading", { name: title }).waitFor();
    try {
      await withdraw();
      await reader.page
        .getByRole("button", { name: "Repository tree", exact: true })
        .click();
      await reader.page
        .getByText("Access withdrawn or repository unavailable.", {
          exact: true,
        })
        .waitFor();
      assert.equal(
        await reader.page.getByRole("heading", { name: title }).count(),
        0,
      );
      console.log(
        "PASS B browser: actual membership withdrawal retires protected document",
      );
    } finally {
      await restoreGrant();
    }
    assert.deepEqual(reader.attempts, []);
    await heartbeat();
    const nonmember = await context(admin);
    assert.equal(
      await nonmember.page
        .getByRole("button", { name: P.name, exact: true })
        .count(),
      0,
    );
    const owner = await context(A);
    await owner.page.getByRole("button", { name: P.name, exact: true }).click();
    await owner.page
      .getByRole("button", { name: "Repository tree", exact: true })
      .waitFor();
    assert.deepEqual(owner.attempts, []);
    assert.deepEqual(nonmember.attempts, []);
    await Promise.all([
      reader.ctx.close(),
      nonmember.ctx.close(),
      owner.ctx.close(),
    ]);
    console.log(
      "PASS B sandboxed Chromium: built Nolia UI, trusted loopback TLS, actual provider and SQL, same-commit links/image, Mermaid and inert fallback, no attempted external request",
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      await app.close();
    }
  }
}
