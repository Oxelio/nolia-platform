import { randomUUID } from "node:crypto";

import { UserIdentifierValueObject } from "@architecture/iam/domain";
import {
  type IamDatabase,
  KyselyAccountDeletionAdapter,
  KyselyAccountExportAdapter,
} from "@architecture/iam-persistence-kysely";
import {
  KyselyOutboxWriterAdapter,
  type MessagingDatabase,
} from "@architecture/messaging-persistence-kysely";
import { migrateDatabase } from "@architecture/postgres-runtime/preparation";
import {
  blankDefinition,
  type Definition,
  type PersonalProfile,
} from "@nolia/agent-profiles";
import Fastify, { type FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { expect, it } from "vitest";

import { NodeAccountArchiveAdapter } from "#adapters/iam/node-account-archive.adapter";
import { authPlugin } from "#app/auth";
import { bindPrivateProfiles } from "#composition-root/agent-profiles.module";
import { createGetCurrentAccountController } from "#iam/get-current-account/get-current-account.controller";
import { getCurrentAccountRouteOptions } from "#iam/get-current-account/get-current-account.route-options";

import { exportPrivateData } from "../../../test/agent-profiles/account-export.js";
import { disposable, url } from "../../../test/agent-profiles/disposable.js";
import { privateProfileRoutes } from "./routes.js";
const origin = "https://nolia.test",
  base = "/v1/me/agent-profiles",
  now = new Date();
const definition: Definition = {
  ...blankDefinition(),
  name: "PRIVATE NAME 219",
  persona: "PRIVATE ROLE 219",
  instructions: "PRIVATE INSTRUCTIONS 219",
  activity: "design",
  destination: "Review desk",
  location: "remote",
  harness: "ChatGPT Web",
  model: "GPT-6.2 Sol",
  reasoning: { kind: "fixed", value: "Medium" },
  capabilities: ["text"],
};
const outbox = (trx: Kysely<IamDatabase>) =>
  new KyselyOutboxWriterAdapter(
    trx
      .$extendTables<{
        messaging_outbox: MessagingDatabase["messaging_outbox"];
      }>()
      .$pickTables<keyof MessagingDatabase>(),
  );
function client(app: FastifyInstance, token: string, view: string) {
  return (method: "GET" | "POST" | "PUT", suffix = "", body?: object) =>
    app.inject({
      method,
      url: base + suffix,
      headers: { cookie: "sid=" + token, origin, "x-nolia-session-view": view },
      ...(body ? { payload: body } : {}),
    });
}
function unpack(r: { json(): { data: PersonalProfile } }) {
  return r.json().data;
}
it.skipIf(!url)(
  "uses the real authenticated endpoints and PostgreSQL transaction; isolates another session, admin, races, retained and erased declarations",
  async () =>
    disposable(async (db, api) => {
      const A = UserIdentifierValueObject.generate().value,
        B = UserIdentifierValueObject.generate().value,
        admin = UserIdentifierValueObject.generate().value;
      const sessions = new Map([
        ["A", A],
        ["A2", A],
        ["B", B],
        ["Admin", admin],
      ]);
      await db
        .insertInto("iam_users")
        .values(
          [A, B, admin].map((id) => ({
            id,
            role: id === admin ? "admin" : "user",
            status: "active",
            session_version: 1,
            created_at: now,
            updated_at: now,
          })),
        )
        .execute();
      const app = Fastify();
      const profiles = bindPrivateProfiles(api);
      await app.register(authPlugin, {
        sessionCookieName: "sid",
        resolveSession: {
          async execute({ sessionId }) {
            const userId = sessions.get(sessionId);
            return userId
              ? {
                  success: true,
                  value: {
                    userId,
                    sessionId,
                    role: userId === admin ? "admin" : "user",
                  },
                }
              : { success: false, error: { code: "session.unauthorized" } };
          },
        },
      });
      await app.register(privateProfileRoutes(profiles, origin), {
        prefix: "/v1",
      });
      await app.register(async (iam) => {
        iam.addHook("preHandler", iam.authenticate);
        iam.get(
          "/v1/iam/me",
          getCurrentAccountRouteOptions,
          createGetCurrentAccountController({
            execute: async ({ actorUserId }) => ({
              success: true,
              value: {
                userId: actorUserId,
                email: null,
                isEmailVerified: false,
                role: "user",
                loginIdentifiers: [],
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
              },
            }),
          }),
        );
      });
      await app.ready();
      const sessionFor = async (token: string) => {
        const response = await app.inject({
          url: "/v1/iam/me",
          headers: { cookie: "sid=" + token },
        });
        expect(response.statusCode).toBe(200);
        const view: unknown = response.json().data.sessionView;
        if (typeof view !== "string" || !view || view === token) {
          throw new Error("Missing session view");
        }
        return view;
      };
      const aView = await sessionFor("A"),
        a2View = await sessionFor("A2"),
        bView = await sessionFor("B");
      const a = client(app, "A", aView),
        a2 = client(app, "A2", a2View),
        b = client(app, "B", bView);
      try {
        expect((await client(app, "absent", aView)("GET")).statusCode).toBe(
          401,
        );
        expect(
          (
            await app.inject({
              method: "POST",
              url: base,
              headers: { cookie: "sid=A" },
              payload: definition,
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              url: base,
              headers: { cookie: "sid=A", origin: "https://other.invalid" },
            })
          ).statusCode,
        ).toBe(403);
        const saved = await a("POST", "", definition);
        expect(saved.statusCode, saved.body).toBe(200);
        const draft = unpack(saved),
          id = "/" + draft.id;
        const active = unpack(
          await a("POST", id + "/activate", { expectedVersion: 1 }),
        );
        expect(active.state).toBe("active");
        expect(unpack(await a2("GET", id))).toEqual(active);
        const snap = await a("GET", "/active-catalogue");
        expect(snap.headers["cache-control"]).toContain("no-store");
        expect(snap.json().data).toMatchObject({ owner: A, count: 1 });
        expect(snap.body).not.toContain(definition.instructions);
        const copy = unpack(await a("POST", id + "/copy"));
        expect(copy).toMatchObject({
          state: "draft",
          writeVersion: 1,
          materialRevision: 1,
        });
        expect(copy.id).not.toBe(draft.id);
        expect(
          unpack(
            await a("POST", "/" + copy.id + "/archive", { expectedVersion: 1 }),
          ).state,
        ).toBe("archived");
        const foreign = unpack(
          await b("POST", "", { ...definition, name: "B PRIVATE 052" }),
        );
        // The same old editor cannot read a different account, write its draft there, or cross a new same-owner session.
        expect(aView).not.toEqual(a2View);
        for (const current of ["B", "A2"]) {
          const stale = client(app, current, aView);
          for (const response of [
            await stale("GET"),
            await stale("POST", "", definition),
            await stale("GET", "/active-catalogue"),
          ]) {
            expect(response.statusCode).toBe(412);
            expect(response.json()).toEqual({
              error: { code: "agent-profiles.session-changed" },
            });
          }
        }
        expect((await b("GET")).json().data).toEqual([foreign]);
        for (const token of ["B", "Admin"]) {
          const visit = client(app, token, await sessionFor(token));
          expect((await visit("GET")).body).not.toContain(draft.id);
          expect(
            (await visit("GET", "/active-catalogue")).json().data.count,
          ).toBe(0);
          for (const [method, suffix, body] of [
            ["GET", "", undefined],
            ["POST", "/copy", undefined],
            ["PUT", "", { expectedVersion: 2, definition }],
            ...["activate", "archive", "restore"].map((k) => [
              "POST",
              "/" + k,
              { expectedVersion: 2 },
            ]),
          ] as const) {
            const target = await visit(
                method as "GET" | "POST" | "PUT",
                id + suffix,
                body as object | undefined,
              ),
              missing = await visit(
                method as "GET" | "POST" | "PUT",
                "/" + randomUUID() + suffix,
                body as object | undefined,
              );
            expect(target.statusCode).toBe(404);
            expect(target.json()).toEqual(missing.json());
          }
        }
        const races = await Promise.all([
          a("PUT", id, {
            expectedVersion: 2,
            definition: { ...definition, name: "rename one" },
          }),
          a2("PUT", id, {
            expectedVersion: 2,
            definition: { ...definition, name: "rename two" },
          }),
        ]);
        expect(races.map((r) => r.statusCode).sort()).toEqual([200, 409]);
        expect(unpack(await a("GET", id))).toMatchObject({
          materialRevision: 2,
          writeVersion: 3,
        });
        const incomplete = unpack(
          await a("POST", "", {
            ...blankDefinition(),
            name: "Private incomplete draft",
          }),
        );
        const rows = await profiles.list(A);
        expect(rows.map((p) => p.id)).not.toContain(foreign.id);
        const auditEvents = await db
          .selectFrom("messaging_outbox")
          .selectAll()
          .execute();
        expect(auditEvents.length).toBeGreaterThan(0);
        for (const marker of [
          definition.name,
          definition.persona,
          definition.instructions,
          "Review desk",
          "rename one",
          "rename two",
        ]) {
          expect(JSON.stringify(auditEvents)).not.toContain(marker);
        }
        const exports = new KyselyAccountExportAdapter(
            api.$pickTables<keyof IamDatabase>(),
            outbox,
          ),
          oldId = randomUUID();
        const historical = new NodeAccountArchiveAdapter().build({
          "manifest.json": JSON.stringify({
            format: "architecture-account-export",
            version: 3,
            files: ["account.json"],
          }),
          "account.json": JSON.stringify({ id: A }),
        });
        await exports.reserve(A, oldId, now);
        expect(await exports.complete(oldId, historical, now)).toBe(true);
        expect(await exports.take(B, oldId, now)).toBeNull();
        expect(await exports.take(A, oldId, now)).toEqual(
          new Uint8Array(historical),
        );
        // Remove the unrelated, empty 017 first so 016 is the migration under test.
        await migrateDatabase(db, "down");
        // Use the ordinary preparation entry point, not just the migration object.
        await expect(migrateDatabase(db, "down")).rejects.toThrow(
          "Database migration failed",
        );
        await migrateDatabase(db, "up");
        expect(unpack(await a("GET", id)).id).toBe(draft.id);
        const exported = await exportPrivateData(api, A);
        expect(exported.get("manifest.json")).toMatchObject({ version: 4 });
        const own = exported.get("agent-profiles.json");
        expect(own).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: incomplete.id, state: "draft" }),
            expect.objectContaining({ id: draft.id, state: "active" }),
            expect.objectContaining({ id: copy.id, state: "archived" }),
          ]),
        );
        expect(JSON.stringify(own)).toContain(definition.instructions);
        expect(JSON.stringify([...exported])).not.toContain("B PRIVATE 052");
        expect(JSON.stringify(own)).not.toContain("confirmed-fixture");
        const erase = new KyselyAccountDeletionAdapter(
            api.$pickTables<keyof IamDatabase>(),
            outbox,
          ),
          request = randomUUID();
        await db
          .updateTable("iam_users")
          .set({ status: "pending_deletion" })
          .where("id", "=", A)
          .execute();
        await db
          .insertInto("iam_account_deletions")
          .values({
            id: request,
            user_id: A,
            previous_status: "active",
            cancellation_token_hash: "test-value",
            requested_at: now,
            scheduled_for: now,
            cancelled_at: now,
            executed_at: null,
            legal_hold_reason: null,
          })
          .execute();
        expect(await erase.eraseIfDue(request, now)).toBeNull();
        expect(
          await db
            .selectFrom("ai_agent_profiles")
            .select("id")
            .where("owner_id", "=", A)
            .execute(),
        ).toHaveLength(3);
        await db
          .updateTable("iam_account_deletions")
          .set({ cancelled_at: null })
          .where("id", "=", request)
          .execute();
        const [gone, lateWrite] = await Promise.all([
          erase.eraseIfDue(request, now),
          a2("PUT", id, { expectedVersion: 3, definition }),
        ]);
        expect(gone).toBe(A);
        expect(lateWrite.statusCode).toBe(403);
        expect(
          await db
            .selectFrom("ai_agent_profiles")
            .select("id")
            .where("owner_id", "=", A)
            .execute(),
        ).toEqual([]);
        expect(unpack(await b("GET", "/" + foreign.id)).id).toBe(foreign.id);
      } finally {
        await app.close();
      }
    }),
  30_000,
);

it.skipIf(!url)(
  "can undo and reapply 016 only on an empty profile store",
  async () =>
    disposable(async (db) => {
      await migrateDatabase(db, "down"); // empty project workspace 017
      await migrateDatabase(db, "down"); // empty private profiles 016
      const hasProfiles = async () =>
        (await db.introspection.getTables()).some(
          (table) => table.name === "ai_agent_profiles",
        );
      expect(await hasProfiles()).toBe(false);
      await migrateDatabase(db, "up");
      expect(await hasProfiles()).toBe(true);
      expect(
        await db.selectFrom("ai_agent_profiles").select("id").execute(),
      ).toEqual([]);
    }),
);
