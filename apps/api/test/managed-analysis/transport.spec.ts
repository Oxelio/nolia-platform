import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { path, providerBody } from "@nolia/managed-analysis";
import { Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { ollamaTransport } from "#adapters/managed-analysis/ollama";
import { Replay } from "#adapters/managed-analysis/replay";
import { buildServer } from "#app/server";
import type { ApplicationModule } from "#composition-root/application.module";
import { readActive } from "#composition-root/managed-analysis.module";
import { ManagedDecision } from "#features/managed-analysis/decision";

import { witnessDeclaredCatalogue } from "../../../../tests/private-routing/declared-recommendations.js";
import { launchManagedBrowser } from "../../../../tests/e2e/managed-browser.js";
import {
  cases,
  fixture,
  privateOriginal,
} from "../../../../tests/managed-analysis/fixtures.js";
const caddy = process.env["NOLIA_TEST_CADDY"],
  redisBin = process.env["NOLIA_TEST_REDIS"],
  chromium = process.env["NOLIA_TEST_CHROMIUM"];
const pathRoot = resolve(import.meta.dirname, "../../../..");
async function port() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const n = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return n;
}
async function until(check: () => boolean | Promise<boolean>, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await check()) {
        return;
      }
    } catch {
      /* bounded readiness */
    }
    await delay(60);
  }
  throw new Error("Synthetic fixture did not become ready");
}
it.skipIf(!caddy || !redisBin || !chromium)(
  "counts 0/0, 1/1 and 1/0 on built HTTPS router, authenticated Fastify, Redis and an isolated actual HTTP choice endpoint",
  async () => {
    if (!caddy || !redisBin || !chromium) {
      throw new Error("Missing isolated transport witness tools");
    }
    const home = mkdtempSync(join(tmpdir(), "nolia-managed-intent-"));
    const diagnostics: string[] = [];
    let logBytes = 0;
    const retain = (data: Buffer) => {
      logBytes += data.length;
      if (logBytes > 262144) {
        throw new Error("Unbounded fixture logs");
      }
      diagnostics.push(data.toString());
    };
    const children: ChildProcess[] = [];
    function child(
      bin: string,
      args: string[],
      extra: Record<string, string> = {},
    ) {
      const proc = spawn(bin, args, {
        env: {
          HOME: home,
          PATH: process.env["PATH"],
          XDG_DATA_HOME: join(home, "data"),
          XDG_CONFIG_HOME: join(home, "config"),
          ...extra,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      proc.stdout.on("data", retain);
      proc.stderr.on("data", retain);
      children.push(proc);
      return proc;
    }
    const ssl = await port(),
      origin = "https://localhost:" + ssl,
      redisPort = await port(),
      subject = "fictional-owner";
    const f = fixture(origin);
    const file = join(home, "records.json");
    const allowed = new Set<string>();
    const registry = (r: ReturnType<typeof f.receipt>, active: boolean) => {
      if (active) {
        allowed.add(r.ref);
      } else {
        allowed.delete(r.ref);
      }
      writeFileSync(
        file,
        JSON.stringify({
          installation: f.d.installation,
          generation: f.d.generation,
          qualifiedUntil: f.d.qualifiedUntil,
          grants: allowed.has(r.ref)
            ? [{ ref: r.ref, subject, scope: r.scope, expiresAt: r.expiresAt }]
            : [],
        }),
      );
    };
    const received: { body: string; fields: string[]; url: string }[] = [];
    const stub = createServer(async (req, res) => {
      const a = [];
      for await (const p of req) {
        a.push(Buffer.from(p));
      }
      const body = Buffer.concat(a).toString();
      received.push({
        body,
        fields: Object.keys(req.headers),
        url: req.url ?? "",
      });
      const value = JSON.parse(body);
      const intent = cases.find(([t]) => t === value.state)?.[1];
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          model: f.d.model,
          answers: { intent: { type: "choice", choice: intent } },
        }),
      );
    });
    const identity = {
      userId: subject,
      sessionId: "fictional-session",
      role: "user",
    };
    const ok = (value: unknown) => ({ success: true, value });
    const user = {
      ...identity,
      email: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isEmailVerified: true,
      loginIdentifiers: [],
    };
    const redis = new Redis({
      port: redisPort,
      host: "127.0.0.1",
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
    });
    let server: Awaited<ReturnType<typeof buildServer>> | undefined;
    let browser: Awaited<ReturnType<typeof launchManagedBrowser>> | undefined;
    try {
      child(redisBin, [
        "--bind",
        "127.0.0.1",
        "--port",
        String(redisPort),
        "--save",
        "",
        "--appendonly",
        "no",
        "--dir",
        home,
      ]);
      await until(async () => {
        if (redis.status === "wait" || redis.status === "end") {
          await redis.connect();
        }
        return redis.status === "ready";
      });
      const replay = new Replay(
        redis,
        "fixture-secret-replay-opaque",
        f.d.installation,
      );
      await replay.prime();
      await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
      const upstreamPort = (stub.address() as AddressInfo).port;
      const ask = ollamaTransport((u, o, cb) =>
        request(new URL(u.pathname, "http://127.0.0.1:" + upstreamPort), o, cb),
      );
      const managedAnalysis = new ManagedDecision({
        describe: () => f.d,
        now: Date.now,
        grant: (b, d, s) => readActive(b, d, s, file),
        claim: (...a) => replay.claim(...a),
        release: (...a) => replay.release(...a),
        provider: ask,
      });
      vi.stubEnv("WEB_ORIGIN", origin);
      vi.stubEnv("TRUSTED_WEB_ADDRESS", "127.0.0.1");
      vi.stubEnv("NOLIA_LOCAL_SWAGGER", "false");
      const module = {
        managedAnalysis,
        webOrigin: origin,
        iam: {
          accounts: { getCurrentAccount: { execute: async () => ok(user) } },
          authentication: {
            resolveSession: {
              execute: async (input: { sessionId: string }) =>
                input.sessionId === "fictional-cookie"
                  ? ok(identity)
                  : { success: false },
            },
          },
          administration: {},
        },
        notifications: { unreadCount: { execute: async () => ok(0) } },
        securityEvents: { record: async () => undefined },
        dispose: async () => undefined,
      } as unknown as ApplicationModule;
      server = await buildServer(
        async () => module,
        new Writable({
          write(chunk, _encoding, done) {
            retain(Buffer.from(chunk));
            done();
          },
        }),
      );
      await server.listen({ host: "127.0.0.1", port: 0 });
      const api = (server.server.address() as AddressInfo).port;
      const site = join(home, "site"),
        desc = Buffer.from(JSON.stringify(f.d)).toString("base64url");
      execFileSync("/bin/sh", [
        join(pathRoot, "apps/web/project-managed-index.sh"),
        desc,
        join(pathRoot, "apps/web/dist"),
        site,
      ]);
      const siteIndex = join(site, "index.html");
      const managedIndex = readFileSync(siteIndex);
      // Qualify the ordinary shipped catalogue before enabling the separate managed interpreter.
      copyFileSync(join(pathRoot, "apps/web/dist/index.html"), siteIndex);
      const cfg = readFileSync(join(pathRoot, "apps/web/Caddyfile"), "utf8")
        .replace("}:443 {", "}:" + ssl + " {")
        .replaceAll("api:3000", "127.0.0.1:" + api);
      const cfile = join(home, "Caddyfile");
      writeFileSync(cfile, cfg);
      child(caddy, ["run", "--config", cfile, "--adapter", "caddyfile"], {
        NOLIA_WEB_HOST: "localhost",
        NOLIA_WEB_ORIGIN: origin,
        NOLIA_STATIC_ROOT: site,
      });
      const ca = join(
        home,
        "data",
        "caddy",
        "pki",
        "authorities",
        "local",
        "root.crt",
      );
      await until(() => readFileSync(ca).length > 0);
      for (const name of [".pki/nssdb", ".local/share/pki/nssdb"]) {
        const db = join(home, name);
        mkdirSync(db, { recursive: true });
        for (const args of [
          ["-N", "--empty-password"],
          ["-A", "-n", "nolia-fixture", "-t", "C,,", "-i", ca],
        ]) {
          execFileSync("certutil", ["-d", "sql:" + db, ...args]);
        }
      }
      browser = await launchManagedBrowser(chromium, home);
      const page = await browser.newPage({ locale: "en-US" });
      await page.context().addCookies([
        {
          url: origin,
          name: "sid",
          value: "fictional-cookie",
          secure: true,
          httpOnly: true,
        },
      ]);
      page.setDefaultTimeout(7000);
      const otherRequests: string[] = [];
      const first: string[] = [];
      page.on("request", (r) => {
        if (new URL(r.url()).pathname !== path) {
          otherRequests.push(r.url() + " " + (r.postData() ?? ""));
        }
        if (r.method() === "POST" && new URL(r.url()).pathname === path) {
          first.push(r.postData() ?? "");
        }
      });
      const loaded = await page.goto(origin + "/ai/router");
      expect(loaded?.status()).toBe(200);
      expect(await loaded?.securityDetails()).toBeTruthy();
      await witnessDeclaredCatalogue(browser, origin, "fictional-cookie");
      expect([first.length, received.length]).toEqual([0, 0]);
      writeFileSync(siteIndex, managedIndex);
      await page.reload();
      await page.locator("#routing-editor").fill(privateOriginal);
      const brief = page.locator("#routing-brief"),
        proof = page.locator("#routing-proof");
      const preview = page.getByRole("button", {
          name: "Verify and preview without sending",
        }),
        confirm = page.getByRole("button", {
          name: "Authorize and send these two messages once",
        });
      const pick = async (text: string, r: unknown) => {
        await brief.fill(text);
        await proof.fill(JSON.stringify(r));
        await preview.click();
      };
      const text = cases[0][0];
      const r = f.receipt(text);
      await pick(text, { ...r, publicKey: f.d.publicKey });
      await page.getByText("Nothing sent: the receipt").waitFor();
      expect(await confirm.count()).toBe(0);
      await pick(text, f.receipt(text + "!"));
      expect(await confirm.count()).toBe(0);
      await pick(text, fixture(origin).receipt(text));
      expect(await confirm.count()).toBe(0);
      const elsewhere = { ...f.d, installation: "other-installation" };
      await pick(text, f.receipt(text, subject, {}, elsewhere));
      expect(await confirm.count()).toBe(0);
      await pick(text, r);
      await confirm.waitFor();
      await page.getByRole("button", { name: "Do not send" }).click();
      await pick(text, r);
      await confirm.waitFor();
      await page.locator("#routing-editor").fill(privateOriginal + "x");
      await page.locator("#routing-editor").fill(privateOriginal);
      expect(await confirm.count()).toBe(0);
      expect([first.length, received.length]).toEqual([0, 0]);
      // Use the real replay guard, including the first 60 s quarantine, not a bypassed clock.
      await until(
        async () =>
          (await replay.claim(
            "fixture-ready",
            "probe",
            new AbortController().signal,
          )) === "ok",
        70000,
      );
      await replay.release("fixture-ready", "probe");
      for (const [sample, intent] of cases) {
        const owned = f.receipt(sample);
        registry(owned, true);
        await pick(sample, owned);
        await confirm.waitFor();
        const [previewBrowser, previewProvider] = await page
          .locator("pre")
          .allTextContents();
        const reply = page.waitForResponse(
          (resp) => new URL(resp.url()).pathname === path,
        );
        await confirm.evaluate((b: HTMLButtonElement) => {
          b.click();
          b.click();
        });
        expect(await (await reply).json()).toEqual({ intent });
        expect(first.at(-1)).toBe(previewBrowser);
        expect(received.at(-1)?.body).toBe(previewProvider);
        expect(JSON.parse(previewProvider ?? "")).toEqual(
          providerBody(f.d, sample),
        );
        expect(received.at(-1)?.fields).not.toContain("cookie");
        expect(received.at(-1)?.fields).not.toContain("origin");
        expect(received.at(-1)?.url).toBe("/v1/systemone");
        await page
          .getByText("Where may the original go?", { exact: true })
          .first()
          .waitFor();
        await page.locator("#routing-editor").fill(privateOriginal + "x");
        await page.locator("#routing-editor").fill(privateOriginal);
      }
      expect([first.length, received.length]).toEqual([4, 4]);
      const revoked = f.receipt(text);
      registry(revoked, true);
      await pick(text, revoked);
      await confirm.waitFor();
      registry(revoked, false);
      const last = page.waitForResponse(
        (resp) => new URL(resp.url()).pathname === path,
      );
      await confirm.click();
      expect((await last).status()).toBe(403);
      expect([first.length, received.length]).toEqual([5, 4]);
      expect(JSON.stringify([...first, ...received])).not.toContain(
        "ORIGINAL-234",
      );
      const persisted = await page.evaluate(() =>
        JSON.stringify([
          Object.entries(localStorage),
          Object.entries(sessionStorage),
        ]),
      );
      const privateData =
        diagnostics.join("") + otherRequests.join(" ") + persisted;
      for (const marker of [
        "ORIGINAL-234",
        "CHOIX-234-A",
        "CHOIX-234-B",
        revoked.signature,
        "fictional-cookie",
      ]) {
        expect(privateData).not.toContain(marker);
      }
      const a = new AbortController().signal;
      expect(await replay.claim("lease1", "person-1", a)).toBe("ok");
      expect(await replay.claim("lease1", "person-1", a)).toBe("duplicate");
      expect(await replay.claim("lease2", "person-1", a)).toBe("capacity");
      expect(await replay.claim("lease3", "person-2", a)).toBe("ok");
      expect(await replay.claim("lease4", "person-3", a)).toBe("capacity");
      await replay.release("lease1", "person-1");
      await replay.release("lease3", "person-2");
      await redis.del("managed-intent:v1:" + f.d.installation + ":continuity");
      expect(await replay.claim("new-attempt", "person-1", a)).toBe(
        "unavailable",
      );
    } finally {
      vi.unstubAllEnvs();
      await browser?.close();
      await server?.close();
      redis.disconnect();
      if (stub.listening) {
        await new Promise<void>((r) => stub.close(() => r()));
      }
      for (const c of children) {
        c.kill("SIGTERM");
      }
      rmSync(home, { recursive: true, force: true });
    }
  },
  140000,
);
