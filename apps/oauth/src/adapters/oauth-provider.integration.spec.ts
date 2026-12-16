import { type ChildProcess, fork } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import {
  DelegatedAuthorization,
  type SecurityEventRecorder,
} from "@architecture/iam/application";
import {
  ClientApplication,
  type ProtectedResource,
  SessionEntity,
  UserIdentifierValueObject,
} from "@architecture/iam/domain";
import {
  type IamDatabase,
  KyselyAccountDeletionAdapter,
  KyselyAccountExportAdapter,
  KyselyDelegatedAuthorizationAdapter,
  KyselyDeliveryEligibilityReader,
} from "@architecture/iam-persistence-kysely";
import {
  createAccessTokenCodec,
  createAccessTokenResolver,
  createOAuthResourceAdmission,
  KyselyAccessTokenStore,
  type ResourceAdmissionInput,
} from "@architecture/iam-persistence-kysely/oauth-credentials";
import { RedisSessionAdapter } from "@architecture/iam-session-redis";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import {
  getAllMigrations,
  type RuntimeDatabase,
} from "@architecture/postgres-runtime";
import fastifyCookie from "@fastify/cookie";
import fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Migrator } from "kysely/migration";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { OAuthOptions } from "#config/oauth.config";

import { buildOAuthRoutes } from "./oauth.routes.js";
import { createOAuthProvider, oauthRequestBudget } from "./oauth-provider.js";

const resource: ProtectedResource = {
  id: "synthetic-account",
  uri: "https://resource.example.test/account",
  permissions: [
    { code: "read", description: "Read" },
    { code: "write", description: "Write" },
  ],
};

const databaseUrl = process.env["IAM_INTEGRATION_DATABASE_URL"];
const redisUrl = process.env["IAM_INTEGRATION_REDIS_URL"];
const issuer = "http://127.0.0.1";
const redirect = "https://client.example.test/callback";
const signingKey = generateKeyPairSync("ec", {
  namedCurve: "P-256",
}).privateKey.export({ format: "jwk" });
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");

describe.skipIf(!databaseUrl || !redisUrl)(
  "Fastify OAuth with PostgreSQL and Redis",
  () => {
    const name = `iam_refactor_test_oauth_${randomUUID().replaceAll("-", "")}`;
    let admin: Pool;
    let db: Kysely<RuntimeDatabase>;
    let redis: Redis;
    let sessions: RedisSessionAdapter;
    let store: KyselyDelegatedAuthorizationAdapter;
    let runtime: Awaited<ReturnType<typeof start>>;
    const hosts: FastifyInstance[] = [];
    const peers: ChildProcess[] = [];
    let peerInputs: { database: string; redis: string };
    const record = vi.fn<SecurityEventRecorder["record"]>();
    const keys: OAuthOptions = {
      issuer,
      cookieKeys: [randomBytes(32).toString("base64url")],
      artifactKeys: [randomBytes(32)],
      accessTokenKeys: [randomBytes(32)],
      bindingKeys: [randomBytes(32)],
      jwks: {
        keys: [
          {
            ...signingKey,
            kid: "oauth-test",
            use: "sig",
            alg: "ES256",
            kty: "EC",
          },
        ],
      },
    };

    async function start(
      options: OAuthOptions,
      resources: readonly ProtectedResource[] = [resource],
    ) {
      const oauth = createOAuthProvider(options, store, sessions, resources);
      const codec = createAccessTokenCodec(options.accessTokenKeys);
      const admission = createOAuthResourceAdmission(
        (deadline, evaluate) =>
          store.boundedTransaction("shared", deadline, (transaction, reader) =>
            evaluate({
              reader,
              resolveAccessToken: createAccessTokenResolver(
                new KyselyAccessTokenStore(transaction),
                codec,
                resources,
              ),
            }),
          ),
        new DelegatedAuthorization(resources),
        { record },
      );
      const app = fastify({ logger: false });
      hosts.push(app);
      await app.register(fastifyCookie);
      await app.register(buildOAuthRoutes(oauth, { record }));
      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      return { oauth, address, app, admission };
    }

    async function startPeer() {
      const peer = fork(
        new URL("./oauth-process-fixture.ts", import.meta.url),
        [],
        {
          execArgv: ["--import", "tsx"],
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          serialization: "advanced",
        },
      );
      peers.push(peer);
      peer.send({ ...peerInputs, options: keys, resources: [resource] });
      const address = await Promise.race([
        once(peer, "message").then(([message]: unknown[]) =>
          z.string().url().parse(message),
        ),
        once(peer, "exit").then(() => {
          throw new Error("OAuth fixture process stopped during startup");
        }),
      ]);
      return address;
    }

    beforeAll(async () => {
      if (!databaseUrl || !redisUrl) {
        throw new Error("OAuth integration fixtures are required");
      }
      const isolated = new URL(databaseUrl);
      if (!isolated.pathname.startsWith("/iam_refactor_test")) {
        throw new Error("Expected disposable IAM test database");
      }
      admin = new Pool({ connectionString: databaseUrl });
      await admin.query(`create database "${name}"`);
      isolated.pathname = `/${name}`;
      peerInputs = { database: isolated.href, redis: redisUrl };
      db = new Kysely({
        dialect: new PostgresDialect({
          pool: new Pool({ connectionString: isolated.href }),
        }),
      });
      const migrated = await new Migrator({
        db,
        provider: { getMigrations: async () => getAllMigrations() },
      }).migrateToLatest();
      if (migrated.error) {
        throw migrated.error;
      }
      await sql`create table oauth_test_guard (account uuid references iam_users(id) deferrable initially deferred)`.execute(
        db,
      );
      await sql`create function oauth_test_reject() returns trigger language plpgsql as $$
        declare artifact_model text := coalesce(tg_argv[0], to_jsonb(NEW)->>'model');
        begin
          if exists (select 1 from oauth_test_faults where model = artifact_model) then
            insert into oauth_test_guard values ('00000000-0000-0000-0000-000000000000');
          end if;
          if artifact_model = 'AccessToken' and exists (select 1 from oauth_test_faults where model = 'Disconnect') then
            perform pg_advisory_xact_lock(7210446);
          end if;
          return NEW;
        end
      $$`.execute(db);
      await sql`create table oauth_test_faults (model text primary key)`.execute(
        db,
      );
      await sql`create trigger oauth_test_commit_failure after insert on iam_oauth_artifacts
      for each row execute function oauth_test_reject()`.execute(db);
      await sql`create trigger oauth_test_access_commit_failure after insert on iam_oauth_access_tokens
      for each row execute function oauth_test_reject('AccessToken')`.execute(
        db,
      );
      redis = new Redis(redisUrl);
      sessions = new RedisSessionAdapter(redis);
      store = new KyselyDelegatedAuthorizationAdapter(
        db.$pickTables<keyof IamDatabase>(),
        (transaction) =>
          new KyselyOutboxWriterAdapter(
            transaction
              .$extendTables<{
                messaging_outbox: MessagingDatabase["messaging_outbox"];
              }>()
              .$pickTables<keyof MessagingDatabase>(),
          ),
      );
      runtime = await start(keys);
    });

    afterAll(async () => {
      await Promise.all(
        peers.map(async (peer) => {
          if (peer.exitCode === null && peer.signalCode === null) {
            const exited = once(peer, "exit");
            peer.disconnect();
            await exited;
          }
        }),
      );
      await Promise.all(hosts.map((host) => host.close()));
      redis?.disconnect();
      await db?.destroy();
      if (admin) {
        await admin.query(`drop database if exists "${name}"`);
        await admin.end();
      }
    });

    async function fixture(
      required = ["read"],
      optional = ["write"],
      targetResource = resource.id,
    ) {
      const userId = UserIdentifierValueObject.generate();
      const accountId = userId.value;
      const created = ClientApplication.register(
        randomUUID(),
        "Synthetic client",
      );
      if (!created.success) {
        throw new Error("Test client registration failed");
      }
      const now = new Date();
      await db
        .insertInto("iam_users")
        .values({
          id: accountId,
          role: "user",
          status: "active",
          session_version: 1,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await store.write(null, (writer) =>
        writer.saveClient(created.value, accountId),
      );
      const client = ClientApplication.rehydrate({
        ...created.value.state,
        enabled: true,
        revision: 1,
        redirectUris: [redirect],
        policies: [{ resourceId: targetResource, required, optional }],
      });
      await store.write(null, (writer) => writer.saveClient(client, accountId));
      async function newSession() {
        const session = SessionEntity.createForUser({
          userId,
          userSessionVersion: 1,
          expiresAt: new Date(Date.now() + 60_000),
        });
        await sessions.save(session);
        return session.identifier;
      }
      return { accountId, client, sid: await newSession(), newSession };
    }

    function forwardedTls(publicIssuer: string): Record<string, string> {
      const url = new URL(publicIssuer);
      return url.protocol === "https:"
        ? { host: url.host, "x-forwarded-proto": "https" }
        : {};
    }

    function browser(sid?: string, server = runtime) {
      let endpoint = server;
      const cookies = new Map<string, string>();
      const scopedCookies = new Map<string, Map<string, string>>();
      if (sid) {
        cookies.set("sid", sid);
      }
      return {
        cookies,
        useIssuer(next: typeof runtime) {
          endpoint = next;
        },
        async request(
          location: string,
          body?: object,
          origin = endpoint.oauth.issuer,
        ) {
          const url = new URL(location, endpoint.oauth.issuer);
          if (/^\/oauth\/consent\/[A-Za-z0-9_-]+$/u.test(url.pathname)) {
            url.pathname += "/decision";
          }
          const cookiePairs = [...cookies];
          for (const [path, values] of scopedCookies) {
            if (
              url.pathname === path ||
              url.pathname.startsWith(path.endsWith("/") ? path : path + "/")
            ) {
              cookiePairs.push(...values);
            }
          }
          const response = await fetch(
            endpoint.address + url.pathname + url.search,
            {
              redirect: "manual",
              method: body ? "POST" : "GET",
              headers: {
                ...forwardedTls(endpoint.oauth.issuer),
                cookie: cookiePairs
                  .map(([key, value]) => `${key}=${value}`)
                  .join("; "),
                ...(body ? { "content-type": "application/json", origin } : {}),
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            },
          );
          for (const raw of response.headers.getSetCookie()) {
            const [pair, ...attributes] = raw.split(";");
            if (!pair) {
              continue;
            }
            const index = pair.indexOf("=");
            const path =
              attributes
                .find((attribute) =>
                  attribute.trim().toLowerCase().startsWith("path="),
                )
                ?.trim()
                .slice(5) ?? url.pathname.replace(/\/[^/]*$/u, "");
            const scoped = scopedCookies.get(path) ?? new Map<string, string>();
            const value = pair.slice(index + 1);
            if (value) {
              scoped.set(pair.slice(0, index), value);
            } else {
              scoped.delete(pair.slice(0, index));
            }
            scopedCookies.set(path, scoped);
          }
          return response;
        },
      };
    }

    const location = (response: Response) =>
      response.headers.get("location") ?? "";
    async function continuation(response: Response) {
      expect(response.status).toBe(200);
      const body = (await response.json()) as { location: string };
      expect(typeof body.location).toBe("string");
      return body.location;
    }
    function authorization(
      clientId: string,
      targetResource = resource.uri,
      scope = "read write",
    ) {
      return (
        "/auth?" +
        new URLSearchParams({
          client_id: clientId,
          response_type: "code",
          redirect_uri: redirect,
          scope,
          resource: targetResource,
          code_challenge: challenge,
          code_challenge_method: "S256",
          state: "test-state",
        })
      );
    }

    async function prompt(
      clientId: string,
      user: ReturnType<typeof browser>,
      url = authorization(clientId),
    ) {
      const first = await user.request(url);
      expect(first.status).toBe(303);
      expect(location(first)).toMatch(/^\/oauth\/consent\//u);
      const login = await user.request(location(first), { confirm: true });
      const resume = await user.request(await continuation(login));
      expect(resume.status).toBe(303);
      expect(location(resume)).toMatch(/^\/oauth\/consent\//u);
      return location(resume);
    }

    it("preserves selective consent and synchronous revocation across credential families", async () => {
      const { accountId, client, sid } = await fixture();
      const user = browser(sid.value);
      const clientId = client.state.publicId;
      const initialCode = await approve(user, await prompt(clientId, user), [
        "read",
      ]);
      const initial = await tokens(await exchange(clientId, initialCode));
      expect(
        await admit(runtime, initial.access_token, "write"),
      ).toBeUndefined();
      expect(await admit(runtime, initial.access_token, "read")).toBeDefined();
      const refresh = (refreshToken: string) =>
        token({
          client_id: clientId,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        });
      const rotated = await tokens(await refresh(initial.refresh_token));
      const extendedCode = await approve(user, await prompt(clientId, user), [
        "read",
        "write",
      ]);
      const extended = await tokens(await exchange(clientId, extendedCode));
      expect(
        await admit(runtime, extended.access_token, "write"),
      ).toBeDefined();
      await store.write(accountId, (writer) =>
        writer.revokeAccountGrants(accountId),
      );
      for (const family of [rotated, extended]) {
        expect(
          await admit(runtime, family.access_token, "read"),
        ).toBeUndefined();
        expect((await refresh(family.refresh_token)).status).toBe(400);
      }
    });

    async function approve(
      user: ReturnType<typeof browser>,
      path: string,
      selected = ["read", "write"],
    ) {
      const accepted = await user.request(path, { selected });
      const resume = await user.request(await continuation(accepted));
      expect(resume.status).toBe(303);
      const url = new URL(location(resume));
      expect(url.searchParams.get("state")).toBe("test-state");
      const code = url.searchParams.get("code");
      expect(typeof code).toBe("string");
      return code ?? "";
    }

    function token(
      data: Record<string, string>,
      address = runtime.address,
      publicIssuer = issuer,
    ) {
      return fetch(address + "/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...forwardedTls(publicIssuer),
        },
        body: new URLSearchParams({ resource: resource.uri, ...data }),
      });
    }

    function exchange(clientId: string, code: string, target = redirect) {
      return token({
        client_id: clientId,
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        ...(target ? { redirect_uri: target } : {}),
      });
    }

    async function tokens(response: Response): Promise<{
      access_token: string;
      refresh_token: string;
      scope: string;
      expires_in: number;
    }> {
      expect(response.status).toBe(200);
      return z
        .object({
          access_token: z.string(),
          refresh_token: z.string(),
          scope: z.string(),
          expires_in: z.number(),
        })
        .parse(await response.json());
    }

    async function admit(
      server: Awaited<ReturnType<typeof start>>,
      token: string,
      permission: string,
    ) {
      const decision = await server.admission({
        token,
        resourceId: resource.id,
        permission,
        deadline: performance.now() + oauthRequestBudget,
      });
      return decision.success ? decision.value : undefined;
    }

    function admitResource(
      token: string | undefined,
      permission: string,
      overrides: Partial<ResourceAdmissionInput> = {},
    ) {
      return runtime.admission({
        token,
        resourceId: resource.id,
        permission,
        deadline: performance.now() + oauthRequestBudget,
        ...overrides,
      });
    }

    it("classifies real OAuth admissions, evaluates legacy callers once and records only safe denial evidence", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const id = client.state.publicId;
      const code = await approve(user, await prompt(id, user), ["read"]);
      const issued = await tokens(await exchange(id, code));
      await sessions.delete(sid);
      record.mockClear();

      expect(
        await admitResource(issued.access_token, "read", {
          advisoryPermission: "write",
        }),
      ).toEqual({
        success: true,
        value: { accountId, advisoryPermissionGranted: false },
      });
      expect(record).not.toHaveBeenCalled();
      expect(await admitResource(issued.access_token, "write")).toEqual({
        success: false,
        error: {
          code: "delegated_authorization.insufficient_permission",
          recoveryPermission: "write",
        },
      });
      expect(record).toHaveBeenCalledExactlyOnceWith(
        "iam.delegated-authorization-denied",
        "denied",
        { actorType: "user", actorId: accountId, subjectId: accountId },
        { reason: "resource_admission_denied" },
      );
      record.mockClear();
      expect(await admitResource(issued.access_token, "other")).toEqual({
        success: false,
        error: { code: "delegated_authorization.insufficient_permission" },
      });
      expect(await admitResource(undefined, "read")).toEqual({
        success: false,
        error: { code: "delegated_authorization.missing_credential" },
      });
      expect(await admitResource(issued.refresh_token, "read")).toEqual({
        success: false,
        error: { code: "delegated_authorization.unusable_credential" },
      });
      expect(
        await admitResource(issued.access_token, "read", {
          resourceId: "different-resource",
        }),
      ).toEqual({
        success: false,
        error: { code: "delegated_authorization.unusable_credential" },
      });
      expect(record.mock.calls.map(([, , actor]) => actor)).toEqual([
        { actorType: "user", actorId: accountId, subjectId: accountId },
        { actorType: "anonymous" },
        { actorType: "anonymous" },
        { actorType: "user", actorId: accountId, subjectId: accountId },
      ]);

      const evaluate = vi.spyOn(
        DelegatedAuthorization.prototype,
        "evaluateAdmission",
      );
      const protocolEntitlements = vi.spyOn(
        DelegatedAuthorization.prototype,
        "currentEntitlements",
      );
      try {
        record.mockClear();
        expect(
          await admit(runtime, issued.access_token, "write"),
        ).toBeUndefined();
        expect(evaluate).toHaveBeenCalledTimes(1);
        expect(protocolEntitlements).not.toHaveBeenCalled();
        expect(record).toHaveBeenCalledTimes(1);
        expect(await admit(runtime, issued.access_token, "read")).toEqual({
          accountId,
        });
      } finally {
        evaluate.mockRestore();
        protocolEntitlements.mockRestore();
      }
    });

    it("only offers recovery for an empty effective scope while the grant and required entitlements remain valid", async () => {
      const { accountId, sid, client } = await fixture([], ["read", "write"]);
      const user = browser(sid.value);
      const id = client.state.publicId;
      const code = await approve(user, await prompt(id, user), ["write"]);
      const issued = await tokens(await exchange(id, code));
      await store.write(accountId, async (writer) => {
        const grant = await writer.activeGrant({
          accountId,
          clientId: client.state.id,
          resourceId: resource.id,
        });
        if (!grant) {
          throw new Error("Missing fixture grant");
        }
        await writer.saveGrantRestriction(
          grant.withdraw("write", [], new Date()),
          {
            permission: "write",
          },
        );
      });
      expect(await admitResource(issued.access_token, "read")).toEqual({
        success: false,
        error: {
          code: "delegated_authorization.insufficient_permission",
          recoveryPermission: "read",
        },
      });
      await store.write(accountId, (writer) =>
        writer.revokeAccountGrants(accountId),
      );
      expect(await admitResource(issued.access_token, "read")).toEqual({
        success: false,
        error: { code: "delegated_authorization.unusable_credential" },
      });
    });

    it("refuses a surviving optional entitlement when its required generation is no longer current", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const id = client.state.publicId;
      const code = await approve(user, await prompt(id, user));
      const issued = await tokens(await exchange(id, code));
      const grant = await store.read((reader) =>
        reader.activeGrant({
          accountId,
          clientId: client.state.id,
          resourceId: resource.id,
        }),
      );
      if (!grant) {
        throw new Error("Missing fixture grant");
      }
      // Isolate required-generation loss while retaining the optional grant and provider family.
      await db
        .updateTable("iam_delegated_grants")
        .set({
          permissions: JSON.stringify(
            grant.state.permissions.map((permission) =>
              permission.code === "read"
                ? { ...permission, generation: randomUUID() }
                : permission,
            ),
          ),
        })
        .where("id", "=", grant.state.id)
        .execute();
      record.mockClear();
      expect(await admitResource(issued.access_token, "write")).toEqual({
        success: false,
        error: { code: "delegated_authorization.unusable_credential" },
      });
      expect(record).toHaveBeenCalledExactlyOnceWith(
        "iam.delegated-authorization-denied",
        "denied",
        { actorType: "anonymous" },
        { reason: "resource_admission_denied" },
      );
    });

    it("validates discovery, admission, authorization inputs and browser session binding", async () => {
      const { accountId, sid, client, newSession } = await fixture();
      const user = browser();
      expect(
        (await user.request("/.well-known/openid-configuration")).status,
      ).toBe(404);
      expect(
        (await user.request("/.well-known/oauth-authorization-server")).status,
      ).toBe(200);
      const requested = authorization(client.state.publicId);
      for (const duplicate of [
        "&resource=https://other.example.test",
        "&resource=",
        "&%73cope=account.read",
        "&response_mode=&response_mode=query",
        "&state=first&state=second",
      ]) {
        const rejected = await user.request(requested + duplicate);
        expect(rejected.status).toBe(400);
        expect(await rejected.json()).toEqual({ error: "invalid_request" });
        expect(location(rejected)).toBe("");
      }
      for (const [name, value] of [
        ["scope", ""],
        ["resource", ""],
        ["response_type", "token"],
        ["response_mode", "fragment"],
        ["code_challenge_method", "plain"],
        ["code_challenge", "invalid"],
      ] as const) {
        const invalid = new URL(requested, issuer);
        invalid.searchParams.set(name, value);
        const rejected = await user.request(invalid.pathname + invalid.search);
        expect(rejected.status).toBe(400);
        expect(await rejected.json()).toEqual({ error: "invalid_request" });
        expect(location(rejected)).toBe("");
      }
      const initial = await user.request(
        requested +
          "&ui_locales=fr-CA+fr&ui_locales=en&future_hint=example&future_hint=&response_mode=&request=ignored&prompt=none",
      );
      expect(initial.status).toBe(303);
      const loginPath = location(initial);
      expect(await continuation(await user.request(loginPath))).toMatch(
        /^\/signin\?continue=/u,
      );
      user.cookies.set("sid", sid.value);
      expect(
        (
          await user.request(
            loginPath,
            { confirm: true },
            "https://other.example.test",
          )
        ).status,
      ).toBe(403);
      const login = await user.request(loginPath, { confirm: true });
      const separateBrowser = browser(sid.value);
      const separate = await separateBrowser.request(
        authorization(client.state.publicId),
      );
      const separateLogin = await separateBrowser.request(location(separate), {
        confirm: true,
      });
      expect(
        (await user.request(await continuation(separateLogin))).status,
      ).toBe(403);
      const resumed = await user.request(await continuation(login));
      expect(resumed.status).toBe(303);
      const consentPath = location(resumed);
      const consent = await user.request(consentPath);
      expect(await consent.json()).toMatchObject({
        phase: "consent",
        resourceUri: resource.uri,
      });
      user.cookies.set("sid", (await newSession()).value);
      expect(
        (await user.request(consentPath, { selected: ["read"] })).status,
      ).toBe(403);
      user.cookies.set("sid", sid.value);
      const code = await approve(user, consentPath, ["read"]);
      expect(
        (await user.request(consentPath, { selected: ["read"] })).status,
      ).toBe(403);
      expect((await exchange(client.state.publicId, code, "")).status).toBe(
        400,
      );
      expect(
        (
          await exchange(
            client.state.publicId,
            code,
            "https://wrong.example.test",
          )
        ).status,
      ).toBe(400);
      const issued = await tokens(await exchange(client.state.publicId, code));
      expect(issued.scope).toBe("read");
      expect(await admit(runtime, issued.access_token, "read")).toBeDefined();
      expect(
        await admit(runtime, issued.access_token, "write"),
      ).toBeUndefined();
      const privateRows = await db
        .selectFrom("iam_oauth_artifacts")
        .selectAll()
        .execute();
      expect(privateRows.every(({ model }) => model !== "AccessToken")).toBe(
        true,
      );
      const accessRows = await db
        .selectFrom("iam_oauth_access_tokens")
        .selectAll()
        .where("account_id", "=", accountId)
        .execute();
      expect(accessRows).toHaveLength(1);
      const providerToken = await runtime.oauth.transactions.run(
        "shared",
        performance.now() + oauthRequestBudget,
        () =>
          new runtime.oauth.artifacts.adapter("AccessToken").find(
            issued.access_token,
          ),
      );
      expect(providerToken).toMatchObject({
        kind: "AccessToken",
        jti: issued.access_token,
        aud: resource.uri,
        scope: "read",
        accountId,
        clientId: client.state.publicId,
      });
      const persisted = JSON.stringify([privateRows, accessRows]);
      for (const bearer of [
        sid.value,
        code,
        issued.access_token,
        issued.refresh_token,
      ]) {
        expect(persisted).not.toContain(bearer);
      }
    });

    it("distinguishes same-name clients on consent, preserves public identity after renaming and requires consent to mandatory permissions", async () => {
      const { accountId, sid, client } = await fixture();
      const other = (await fixture()).client;
      const user = browser(sid.value);
      const requested = authorization(client.state.publicId);
      const unsupported = new URL(requested, issuer);
      unsupported.searchParams.set("scope", "read write unknown");
      const invalidScope = await user.request(
        unsupported.pathname + unsupported.search,
      );
      expect(invalidScope.status).toBe(303);
      const scopeError = new URL(location(invalidScope));
      expect(scopeError.origin + scopeError.pathname).toBe(redirect);
      expect(scopeError.searchParams.get("error")).toBe("invalid_scope");
      expect(scopeError.searchParams.has("code")).toBe(false);
      const first = await prompt(
        client.state.publicId,
        user,
        requested + "&required_permissions=write",
      );
      const second = await prompt(other.state.publicId, user);
      for (const [page, application] of [
        [first, client],
        [second, other],
      ] as const) {
        const response = await user.request(page);
        expect(response.status).toBe(200);
        const payload = await response.json();
        expect(payload).toMatchObject({
          applicationName: "Synthetic client",
          applicationId: application.state.publicId,
          required: [{ code: "read", description: "Read" }],
          optional: [{ code: "write", description: "Write" }],
        });
        expect(JSON.stringify(payload)).not.toContain(application.state.id);
      }
      const refused = await user.request(
        await continuation(await user.request(second, { selected: ["write"] })),
      );
      expect(new URL(location(refused)).searchParams.get("error")).toBe(
        "access_denied",
      );
      expect(
        await store.read((reader) => reader.currentGrants(accountId)),
      ).toEqual([]);
      const renamed = ClientApplication.rehydrate({
        ...client.state,
        displayName: "Renamed synthetic client",
        revision: client.state.revision + 1,
      });
      await store.write(null, (writer) =>
        writer.saveClient(renamed, accountId),
      );
      expect((await user.request(first)).status).toBe(403);
      const fresh = await user.request(
        await prompt(client.state.publicId, user),
      );
      expect(await fresh.json()).toMatchObject({
        applicationName: "Renamed synthetic client",
        applicationId: client.state.publicId,
      });
    });

    it("blocks new consent and existing credentials for disabled clients until fresh authorization", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const publicId = client.state.publicId;
      const code = await approve(user, await prompt(publicId, user), ["read"]);
      const original = await tokens(await exchange(publicId, code));
      const change = (enabled: boolean, revision: number) =>
        store.write(null, (writer) =>
          writer.saveClient(
            ClientApplication.rehydrate({ ...client.state, enabled, revision }),
            accountId,
          ),
        );
      await change(false, 2);
      expect((await user.request(authorization(publicId))).status).toBe(400);
      expect(
        await admit(runtime, original.access_token, "read"),
      ).toBeUndefined();
      const renewal = await token({
        client_id: publicId,
        grant_type: "refresh_token",
        refresh_token: original.refresh_token,
      });
      expect(renewal.status).toBe(401);
      expect(await renewal.json()).toEqual({ error: "invalid_client" });
      await change(true, 3);
      expect(
        await admit(runtime, original.access_token, "read"),
      ).toBeUndefined();
      const fresh = await tokens(
        await exchange(
          publicId,
          await approve(user, await prompt(publicId, user), ["read"]),
        ),
      );
      expect(await admit(runtime, fresh.access_token, "read")).toBeDefined();
      expect(
        await admit(runtime, original.access_token, "read"),
      ).toBeUndefined();
    });

    it("fails closed when PostgreSQL authorization is unavailable, without recording a business denial", async () => {
      const { sid, client } = await fixture();
      const user = browser(sid.value);
      const code = await approve(
        user,
        await prompt(client.state.publicId, user),
        ["read"],
      );
      const issued = await tokens(await exchange(client.state.publicId, code));
      const pendingCode = await approve(
        user,
        await prompt(client.state.publicId, user),
        ["read"],
      );
      const held = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const blocker = db.transaction().execute(async (trx) => {
        await sql`select pg_advisory_xact_lock(728194002)`.execute(trx);
        held.resolve(undefined);
        await release.promise;
      });
      record.mockClear();
      try {
        await Promise.race([held.promise, blocker]);
        await expect(
          admitResource(issued.access_token, "read"),
        ).rejects.toMatchObject({ code: "55P03" });
        await expect(
          admit(runtime, issued.access_token, "read"),
        ).rejects.toMatchObject({ code: "55P03" });
        const response = await exchange(client.state.publicId, pendingCode);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: "server_error" });
        expect(record).not.toHaveBeenCalled();
      } finally {
        release.resolve(undefined);
        await blocker;
      }
      await expect(
        admitResource(issued.access_token, "read", {
          deadline: performance.now() - 1,
        }),
      ).rejects.toThrow();
      expect(record).not.toHaveBeenCalled();
      expect(await admit(runtime, issued.access_token, "read")).toBeDefined();
      await tokens(await exchange(client.state.publicId, pendingCode));
    });

    it("suppresses commit-failed consent and token responses and supports retry of rolled back consumption", async () => {
      const { sid, client } = await fixture();
      const user = browser(sid.value);
      const path = await prompt(client.state.publicId, user);
      record.mockClear();
      await sql`insert into oauth_test_faults values ('Grant')`.execute(db);
      try {
        const failed = await user.request(path, { selected: ["read"] });
        expect(failed.status).toBe(503);
        expect(location(failed)).toBe("");
        expect(failed.headers.getSetCookie()).toEqual([]);
        expect(record).not.toHaveBeenCalled();
      } finally {
        await sql`delete from oauth_test_faults`.execute(db);
      }
      const code = await approve(user, path);
      await sql`insert into oauth_test_faults values ('AccessToken')`.execute(
        db,
      );
      try {
        const failed = await exchange(client.state.publicId, code);
        expect(failed.status).toBe(503);
        expect(await failed.json()).toEqual({ error: "server_error" });
        expect(record).not.toHaveBeenCalled();
      } finally {
        await sql`delete from oauth_test_faults`.execute(db);
      }
      await tokens(await exchange(client.state.publicId, code));
    });

    it("rolls back consumption when the socket disconnects before the commit decision", async () => {
      const { sid, client } = await fixture();
      const user = browser(sid.value);
      const code = await approve(
        user,
        await prompt(client.state.publicId, user),
      );
      const form = new URLSearchParams({
        client_id: client.state.publicId,
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirect,
        resource: resource.uri,
      }).toString();
      await sql`insert into oauth_test_faults values ('Disconnect')`.execute(
        db,
      );
      try {
        await db.connection().execute(async (connection) => {
          await sql`select pg_advisory_lock(7210446)`.execute(connection);
          const request = httpRequest(runtime.address + "/token", {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              "content-length": Buffer.byteLength(form),
            },
          });
          const closed = new Promise<void>((resolve) =>
            request.on("error", () => resolve()),
          );
          request.end(form);
          try {
            const deadline = performance.now() + 900;
            let waiting = false;
            do {
              const result = await sql<{ blocked: boolean }>`
                select exists (select 1 from pg_locks
                  where locktype = 'advisory' and objid = 7210446 and not granted) as blocked
              `.execute(connection);
              waiting = result.rows[0]?.blocked ?? false;
              if (!waiting) {
                await delay(10);
              }
            } while (!waiting && performance.now() < deadline);
            expect(waiting).toBe(true);
            request.destroy();
            await closed;
            await delay(25);
          } finally {
            request.destroy();
            await sql`select pg_advisory_unlock(7210446)`.execute(connection);
          }
        });
      } finally {
        await sql`delete from oauth_test_faults`.execute(db);
      }
      await tokens(await exchange(client.state.publicId, code));
    });

    it("keeps code redemption committed when the response connection is lost", async () => {
      const { accountId, sid, client } = await fixture();
      const clientId = client.state.publicId;
      const user = browser(sid.value);
      const code = await approve(user, await prompt(clientId, user), ["read"]);
      const receiver = await start(keys);
      receiver.app.server.prependOnceListener(
        "request",
        (_request, response) => {
          response.end = () => response.destroy();
        },
      );

      await expect(
        token(
          {
            client_id: clientId,
            grant_type: "authorization_code",
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
          },
          receiver.address,
        ),
      ).rejects.toThrow();
      const persisted = await db
        .selectFrom("iam_oauth_access_tokens")
        .select("family_id")
        .where("account_id", "=", accountId)
        .executeTakeFirstOrThrow();
      const redeemed = await db
        .selectFrom("iam_oauth_artifacts")
        .select("consumed")
        .where("family_id", "=", persisted.family_id)
        .where("model", "=", "AuthorizationCode")
        .executeTakeFirstOrThrow();
      expect(redeemed.consumed).not.toBeNull();

      const retry = await exchange(clientId, code);
      expect(retry.status).toBe(400);
      expect(await retry.json()).toEqual({ error: "invalid_grant" });
    });

    it("releases an incomplete token request without consuming its code", async () => {
      const { sid, client } = await fixture();
      const clientId = client.state.publicId;
      const user = browser(sid.value);
      const code = await approve(user, await prompt(clientId, user), ["read"]);
      const form = new URLSearchParams({
        client_id: clientId,
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirect,
        resource: resource.uri,
      }).toString();

      const request = httpRequest(runtime.address + "/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "content-length": Buffer.byteLength(form),
        },
      });
      try {
        const closed = once(request, "close", {
          signal: AbortSignal.timeout(3500),
        });
        request.write(form.slice(0, -1));
        await expect(closed).rejects.toMatchObject({ code: "ECONNRESET" });
      } finally {
        request.destroy();
      }
      await tokens(await exchange(clientId, code));
    });

    it("retains grant lineage across rotation, withdrawal, regrant and cross-instance replay", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const publicId = client.state.publicId;
      const code = await approve(user, await prompt(publicId, user));
      const initial = await tokens(await exchange(publicId, code));
      expect(
        await admitResource(initial.access_token, "read", {
          advisoryPermission: "write",
        }),
      ).toEqual({
        success: true,
        value: { accountId, advisoryPermissionGranted: true },
      });
      const grantId = await store.write(accountId, async (writer) => {
        const grant = await writer.activeGrant({
          accountId,
          clientId: client.state.id,
          resourceId: resource.id,
        });
        if (!grant) {
          throw new Error("Expected a test grant");
        }
        await writer.saveGrantRestriction(
          grant.withdraw("write", ["read"], new Date()),
          { permission: "write" },
        );
        return grant.state.id;
      });
      expect(
        await admit(runtime, initial.access_token, "write"),
      ).toBeUndefined();
      expect(
        await admitResource(initial.access_token, "read", {
          advisoryPermission: "write",
        }),
      ).toEqual({
        success: true,
        value: { accountId, advisoryPermissionGranted: false },
      });
      expect(await admitResource(initial.access_token, "write")).toEqual({
        success: false,
        error: {
          code: "delegated_authorization.insufficient_permission",
          recoveryPermission: "write",
        },
      });
      await approve(user, await prompt(publicId, user));
      expect(
        await admit(runtime, initial.access_token, "write"),
      ).toBeUndefined();
      const rotatedKeys: OAuthOptions = {
        ...keys,
        artifactKeys: [randomBytes(32), keys.artifactKeys[0]],
        accessTokenKeys: [randomBytes(32), keys.accessTokenKeys[0]],
        bindingKeys: [randomBytes(32), keys.bindingKeys[0]],
        cookieKeys: [randomBytes(32).toString("base64url"), keys.cookieKeys[0]],
      };
      const second = await start(rotatedKeys);
      const refresh = {
        client_id: publicId,
        grant_type: "refresh_token",
        refresh_token: initial.refresh_token,
      };
      const renewed = await tokens(await token(refresh, second.address));
      expect(renewed.scope).toBe("read");
      expect(await admit(second, renewed.access_token, "read")).toBeDefined();
      await sessions.delete(sid);
      expect((await token(refresh, second.address)).status).toBe(400);
      expect(await admit(second, renewed.access_token, "read")).toBeUndefined();
      const facts = await db
        .selectFrom("messaging_outbox")
        .select("topic")
        .where("aggregate_id", "=", grantId)
        .execute();
      expect(facts.map(({ topic }) => topic)).toEqual(
        expect.arrayContaining([
          "iam.delegated-grant-created",
          "iam.delegated-grant-extended",
        ]),
      );
    });

    it("rotates the access-token and private-artifact rings independently", async () => {
      const { client, sid } = await fixture();
      const clientId = client.state.publicId;
      const user = browser(sid.value);
      const code = await approve(user, await prompt(clientId, user), ["read"]);
      const original = await tokens(await exchange(clientId, code));
      const refresh = (refreshToken: string, address: string) =>
        token(
          {
            client_id: clientId,
            grant_type: "refresh_token",
            refresh_token: refreshToken,
          },
          address,
        );

      const accessRotatedKeys: OAuthOptions = {
        ...keys,
        accessTokenKeys: [randomBytes(32), keys.accessTokenKeys[0]],
      };
      const accessRotated = await start(accessRotatedKeys);
      expect(
        await admit(accessRotated, original.access_token, "read"),
      ).toBeDefined();
      const accessRotatedTokens = await tokens(
        await refresh(original.refresh_token, accessRotated.address),
      );
      expect(
        await admit(accessRotated, accessRotatedTokens.access_token, "read"),
      ).toBeDefined();
      expect(
        await admit(runtime, accessRotatedTokens.access_token, "read"),
      ).toBeUndefined();

      const privateRotated = await start({
        ...accessRotatedKeys,
        artifactKeys: [randomBytes(32), keys.artifactKeys[0]],
      });
      expect(
        await admit(privateRotated, accessRotatedTokens.access_token, "read"),
      ).toBeDefined();
      const privateRotatedTokens = await tokens(
        await refresh(
          accessRotatedTokens.refresh_token,
          privateRotated.address,
        ),
      );
      expect(
        await admit(accessRotated, privateRotatedTokens.access_token, "read"),
      ).toBeDefined();
      const next = await tokens(
        await refresh(
          privateRotatedTokens.refresh_token,
          privateRotated.address,
        ),
      );
      expect(
        await admit(privateRotated, next.access_token, "read"),
      ).toBeDefined();
    });

    it("accepts pending interactions during cookie-key overlap and preserves credentials after retirement", async () => {
      const { client, sid } = await fixture();
      const clientId = client.state.publicId;
      const overlappingInteraction = browser(sid.value);
      const retiredInteraction = browser(sid.value);
      const duringOverlap = await prompt(clientId, overlappingInteraction);
      const afterRetirement = await prompt(clientId, retiredInteraction);
      const newKey = randomBytes(32).toString("base64url");
      const overlap = await start({
        ...keys,
        cookieKeys: [newKey, keys.cookieKeys[0]],
      });
      overlappingInteraction.useIssuer(overlap);
      const code = await approve(overlappingInteraction, duringOverlap, [
        "read",
      ]);
      const issued = await tokens(await exchange(clientId, code));

      const retired = await start({ ...keys, cookieKeys: [newKey] });
      retiredInteraction.useIssuer(retired);
      const refused = await retiredInteraction.request(afterRetirement);
      expect(refused.status).toBe(403);
      expect(location(refused)).toBe("");
      expect(await admit(retired, issued.access_token, "read")).toBeDefined();
      const renewed = await tokens(
        await token(
          {
            client_id: clientId,
            grant_type: "refresh_token",
            refresh_token: issued.refresh_token,
          },
          retired.address,
        ),
      );
      expect(await admit(retired, renewed.access_token, "read")).toBeDefined();
    });

    it("retains delegated access and renewal after the first-party session is removed", async () => {
      const { accountId, client, sid } = await fixture();
      const clientId = client.state.publicId;
      const user = browser(sid.value);
      const code = await approve(user, await prompt(clientId, user), ["read"]);
      const issued = await tokens(await exchange(clientId, code));
      const refresh = (refreshToken: string) =>
        token({
          client_id: clientId,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        });

      await sessions.delete(sid);
      expect(await admit(runtime, issued.access_token, "read")).toBeDefined();
      const renewed = await tokens(await refresh(issued.refresh_token));

      await store.write(accountId, (writer) =>
        writer.revokeAccountGrants(accountId),
      );
      expect(
        await admit(runtime, renewed.access_token, "read"),
      ).toBeUndefined();
      expect((await refresh(renewed.refresh_token)).status).toBe(400);
    });

    it("serializes concurrent redemption and commits replay invalidation of only the credential family", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const publicId = client.state.publicId;
      const code = await approve(user, await prompt(publicId, user));
      const address = await startPeer();
      const results = await Promise.all([
        exchange(publicId, code),
        token(
          {
            client_id: publicId,
            grant_type: "authorization_code",
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
          },
          address,
        ),
      ]);
      expect(results.map(({ status }) => status).sort()).toEqual([200, 400]);
      const successful = results.find(({ status }) => status === 200);
      if (!successful) {
        throw new Error("Expected one successful exchange");
      }
      const issued = await tokens(successful);
      expect(await admit(runtime, issued.access_token, "read")).toBeUndefined();
      await store.read(async (reader) => {
        expect(
          await reader.activeGrant({
            accountId,
            clientId: client.state.id,
            resourceId: resource.id,
          }),
        ).toBeDefined();
      });
      const anotherCode = await approve(user, await prompt(publicId, user));
      const second = await tokens(await exchange(publicId, anotherCode));
      const refresh = {
        client_id: publicId,
        grant_type: "refresh_token",
        refresh_token: second.refresh_token,
      };
      const renewal = await Promise.all([
        token(refresh),
        token(refresh, address),
      ]);
      expect(renewal.map(({ status }) => status).sort()).toEqual([200, 400]);
      expect((await token(refresh)).status).toBe(400);
    });

    it("rejects stale authorization after revocation, stale Redis generation and an expired family", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const publicId = client.state.publicId;
      const page = await prompt(publicId, user);
      await store.write(accountId, (writer) =>
        writer.revokeAccountGrants(accountId),
      );
      const stale = await user.request(page, { selected: ["read"] });
      const denied = await user.request(await continuation(stale));
      expect(new URL(location(denied)).searchParams.get("error")).toBe(
        "access_denied",
      );
      const code = await approve(user, await prompt(publicId, user));
      const issued = await tokens(await exchange(publicId, code));
      await db
        .updateTable("iam_oauth_families")
        .set({ expires_at: new Date(Date.now() - 1) })
        .where("account_id", "=", accountId)
        .execute();
      expect(await admit(runtime, issued.access_token, "read")).toBeUndefined();
      expect(
        (
          await token({
            client_id: publicId,
            grant_type: "refresh_token",
            refresh_token: issued.refresh_token,
          })
        ).status,
      ).toBe(400);
      await runtime.oauth.purgeExpired();
      expect(
        await db
          .selectFrom("iam_oauth_families")
          .select("id")
          .where("account_id", "=", accountId)
          .execute(),
      ).toEqual([]);
      const interaction = await prompt(publicId, user);
      await db
        .updateTable("iam_users")
        .set({ session_version: 2 })
        .where("id", "=", accountId)
        .execute();
      expect(
        (await user.request(interaction, { selected: ["read"] })).status,
      ).toBe(403);
    });

    it("bounds advertised and persisted credential lifetimes without expiring the IAM grant", async () => {
      const { accountId, client, sid } = await fixture();
      const clientId = client.state.publicId;
      const user = browser(sid.value);
      const path = await prompt(clientId, user);
      const artifact = (model: string) =>
        db
          .selectFrom("iam_oauth_artifacts")
          .select("expires_at")
          .where("account_id", "=", accountId)
          .where("model", "=", model);
      const family = db
        .selectFrom("iam_oauth_families")
        .select(["id", "expires_at"])
        .where("account_id", "=", accountId);
      const refresh = (refreshToken: string) =>
        token({
          client_id: clientId,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        });
      function expectTtl(
        expiry: Date,
        before: number,
        after: number,
        ttlMs: number,
      ) {
        expect(expiry.getTime()).toBeGreaterThanOrEqual(before + ttlMs - 1000);
        expect(expiry.getTime()).toBeLessThanOrEqual(after + ttlMs);
      }

      const beforeCode = Date.now();
      const code = await approve(user, path, ["read"]);
      const afterCode = Date.now();
      const pending =
        await artifact("AuthorizationCode").executeTakeFirstOrThrow();
      expectTtl(pending.expires_at, beforeCode, afterCode, 5 * 60_000);
      const lineage = await family.executeTakeFirstOrThrow();
      const day = 24 * 60 * 60_000;
      expectTtl(lineage.expires_at, beforeCode, afterCode, 90 * day);

      const beforeExchange = Date.now();
      const issued = await tokens(await exchange(clientId, code));
      const afterExchange = Date.now();
      expect(issued.expires_in).toBe(600);
      const initialRefresh =
        await artifact("RefreshToken").executeTakeFirstOrThrow();
      expectTtl(
        initialRefresh.expires_at,
        beforeExchange,
        afterExchange,
        30 * day,
      );

      let latest = issued;
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        for (const days of [29, 58, 87]) {
          vi.setSystemTime(new Date(afterExchange + days * day));
          latest = await tokens(await refresh(latest.refresh_token));
        }
        vi.setSystemTime(new Date(lineage.expires_at.getTime() - 120_000));
        const renewed = await tokens(await refresh(latest.refresh_token));
        const currentRefresh = await artifact("RefreshToken")
          .where("consumed", "is", null)
          .executeTakeFirstOrThrow();
        const currentAccess = await db
          .selectFrom("iam_oauth_access_tokens")
          .select("expires_at")
          .where("family_id", "=", lineage.id)
          .where("expires_at", ">", new Date())
          .executeTakeFirstOrThrow();
        expect(renewed.expires_in).toBeGreaterThan(0);
        expect(renewed.expires_in).toBeLessThanOrEqual(120);
        expect(renewed.expires_in).toBe(
          Math.floor(currentAccess.expires_at.getTime() / 1000) -
            Math.floor(Date.now() / 1000),
        );
        for (const credential of [currentRefresh, currentAccess]) {
          expect(credential.expires_at.getTime()).toBeLessThanOrEqual(
            lineage.expires_at.getTime(),
          );
        }

        vi.setSystemTime(new Date(lineage.expires_at.getTime() + 1_000));
        expect(
          await admit(runtime, renewed.access_token, "read"),
        ).toBeUndefined();
        expect((await refresh(renewed.refresh_token)).status).toBe(400);
      } finally {
        vi.useRealTimers();
      }
      const grant = await db
        .selectFrom("iam_delegated_grants")
        .select("revoked_at")
        .where("account_id", "=", accountId)
        .executeTakeFirstOrThrow();
      expect(grant.revoked_at).toBeNull();
    });

    it("purges expired private artifacts by their complete model and record identity", async () => {
      const id = randomUUID();
      const now = Date.now();
      await db
        .insertInto("iam_oauth_artifacts")
        .values([
          {
            model: "Session",
            id,
            payload: Buffer.from("synthetic private data"),
            expires_at: new Date(now - 1_000),
          },
          {
            model: "Interaction",
            id,
            payload: Buffer.from("synthetic private data"),
            expires_at: new Date(now + 60_000),
          },
        ])
        .execute();
      await runtime.oauth.purgeExpired();
      expect(
        await db
          .selectFrom("iam_oauth_artifacts")
          .select("model")
          .where("id", "=", id)
          .execute(),
      ).toEqual([{ model: "Interaction" }]);
    });

    it("preserves existing access on denial and cancellation, and holds the prompt to its original account", async () => {
      const { accountId, sid, client } = await fixture();
      const other = await fixture();
      const user = browser(sid.value);
      const publicId = client.state.publicId;
      const code = await approve(user, await prompt(publicId, user), ["read"]);
      const issued = await tokens(await exchange(publicId, code));
      record.mockClear();
      for (const decision of [{ deny: true }, { cancel: true }]) {
        const page = await prompt(publicId, user);
        user.cookies.set("sid", other.sid.value);
        expect((await user.request(page)).status).toBe(403);
        expect(
          (await user.request(page, { selected: ["read", "write"] })).status,
        ).toBe(403);
        user.cookies.set("sid", sid.value);
        const denied = await user.request(
          await continuation(await user.request(page, decision)),
        );
        expect(new URL(location(denied)).searchParams.get("error")).toBe(
          "access_denied",
        );
        expect(await admit(runtime, issued.access_token, "read")).toBeDefined();
        const grant = await store.read((reader) =>
          reader.activeGrant({
            accountId,
            clientId: client.state.id,
            resourceId: resource.id,
          }),
        );
        expect(grant?.state.permissions.map(({ code }) => code)).toEqual([
          "read",
        ]);
      }
      for (const reason of ["consent_denied", "consent_cancelled"]) {
        expect(record).toHaveBeenCalledWith(
          "iam.delegated-authorization-denied",
          "denied",
          expect.objectContaining({ actorId: accountId, subjectId: accountId }),
          { reason },
        );
      }
      expect(
        await admit(runtime, issued.access_token, "write"),
      ).toBeUndefined();
      expect(record).toHaveBeenCalledWith(
        "iam.delegated-authorization-denied",
        "denied",
        { actorType: "user", actorId: accountId, subjectId: accountId },
        { reason: "resource_admission_denied" },
      );
      const audit = JSON.stringify(record.mock.calls);
      for (const secret of [
        sid.value,
        other.sid.value,
        code,
        issued.access_token,
        issued.refresh_token,
        redirect,
      ]) {
        expect(audit).not.toContain(secret);
      }
    });

    it("withholds credentials after revocation before provider resume or before code exchange", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const publicId = client.state.publicId;
      const page = await prompt(publicId, user);
      const resume = await continuation(
        await user.request(page, { selected: ["read"] }),
      );
      await store.write(accountId, (writer) =>
        writer.revokeAccountGrants(accountId),
      );
      const denied = await user.request(resume);
      expect(new URL(location(denied)).searchParams.get("error")).toBe(
        "access_denied",
      );
      const code = await approve(user, await prompt(publicId, user), ["read"]);
      await store.write(accountId, (writer) =>
        writer.revokeAccountGrants(accountId),
      );
      expect((await exchange(publicId, code)).status).toBe(400);
    });

    it("erases account-linked OAuth interactions, provider artifacts, families, confirmation attempts, and exports together", async () => {
      const { accountId, sid, client } = await fixture();
      const user = browser(sid.value);
      const publicId = client.state.publicId;
      const code = await approve(user, await prompt(publicId, user));
      const issued = await tokens(await exchange(publicId, code));
      await prompt(publicId, user);
      const iamDb = db.$pickTables<keyof IamDatabase>();
      const outbox = (trx: typeof iamDb) =>
        new KyselyOutboxWriterAdapter(trx as never);
      const exports = new KyselyAccountExportAdapter(iamDb, outbox);
      const now = new Date();
      const deletionId = randomUUID();
      const exportId = randomUUID();
      expect(await exports.reserve(accountId, exportId, now)).toMatchObject({
        created: true,
      });
      await db
        .insertInto("iam_critical_client_attempts")
        .values({ user_id: accountId, timestamps: [now] })
        .execute();
      const linked = [
        "iam_oauth_pending",
        "iam_oauth_families",
        "iam_oauth_artifacts",
        "iam_oauth_access_tokens",
        "iam_delegated_grants",
      ] as const;
      async function rows(table: (typeof linked)[number]) {
        return db
          .selectFrom(table)
          .select("account_id")
          .where("account_id", "=", accountId)
          .execute();
      }
      for (const table of linked) {
        expect(await rows(table)).not.toHaveLength(0);
      }
      await db
        .updateTable("iam_users")
        .set({ status: "pending_deletion" })
        .where("id", "=", accountId)
        .execute();
      await db
        .insertInto("iam_account_deletions")
        .values({
          id: deletionId,
          user_id: accountId,
          previous_status: "active",
          cancellation_token_hash: randomUUID(),
          requested_at: now,
          scheduled_for: now,
          cancelled_at: null,
          executed_at: null,
          legal_hold_reason: null,
        })
        .execute();
      const deletion = new KyselyAccountDeletionAdapter(iamDb, outbox);
      expect(await deletion.eraseIfDue(deletionId, new Date())).toBe(accountId);
      expect(
        await new KyselyDeliveryEligibilityReader(
          iamDb,
        ).readAffectedUserDeliveryEligibility(accountId),
      ).toBe("erased");
      for (const table of linked) {
        expect(await rows(table)).toEqual([]);
      }
      expect(
        await db
          .selectFrom("iam_critical_client_attempts")
          .select("user_id")
          .where("user_id", "=", accountId)
          .execute(),
      ).toEqual([]);
      expect(
        await db
          .selectFrom("iam_account_exports")
          .select("id")
          .where("id", "=", exportId)
          .execute(),
      ).toEqual([]);
      expect(await admit(runtime, issued.access_token, "read")).toBeUndefined();
    });
  },
);
