/**
 * Opt-in black-box qualification. All accounts, databases and repositories are synthetic.
 * Run only with an explicitly named nolia239 disposable Compose stack. Does not read
 * GitHub, a developer database, an existing checkout, a personal token or a user project.
 */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";

import Fastify from "fastify";
import { authPlugin } from "#app/auth";
import { sessionView } from "#helpers/session-view";
import {
  privateProjectRoutes,
  projectReadSessionStillLive,
} from "../src/features/project-workspaces/routes.ts";
import { sql } from "kysely";
import { UserIdentifierValueObject } from "@architecture/iam/domain";
import { RequestAccountDeletionUseCase } from "@architecture/iam/application";
import {
  KyselyUserAdapter,
  KyselyAccountDeletionAdapter,
  KyselyAccountExportAdapter,
  KyselyPublishedConfigurationReader,
  KyselyLoginIdentityAdapter,
} from "@architecture/iam-persistence-kysely";
import { KyselyOutboxWriterAdapter } from "@architecture/messaging-persistence-kysely";
import {
  createPostgresDatabase,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";
import {
  migrateDatabase,
  prepareDatabase,
} from "@architecture/postgres-runtime/preparation";
import { PrivateProjects } from "@nolia/project-workspaces";
import * as installedAdapter from "@nolia/project-workspaces-installation";
import {
  bootstrap,
  localFetch,
} from "../../../scripts/private-projects/bootstrap.mjs";
import { witnessPackagedWorker } from "../../../scripts/private-projects/packaged-worker.mjs";
import {
  fixtureName,
  requireFixtureDirectory,
  readSecret,
  docker,
  compose,
  byName,
} from "../../../scripts/private-projects/fixture-runtime.mjs";
import { withDisposableProjectFixture } from "../../../scripts/private-projects/fixture-lifecycle.mjs";
import { witnessReadB } from "./private-projects-b.mjs";
import { witnessBrowserB } from "./private-projects-browser-b.mjs";
import { witnessRestoreB } from "./private-projects-restore-b.mjs";
export async function runQualification(raw, adapter = installedAdapter) {
  const project = fixtureName(raw);
  requireFixtureDirectory(project);
  const {
    PostgresProjects,
    ProjectReconciler,
    ForgeProvisioner,
    OrdinaryRepository,
    CredentialVault,
    repoName,
    mirrorLogin,
    projectDeletionDependencies,
    projectMigrations,
  } = adapter;
  const dc = (...args) => compose(project, args, { testDatabase: true });
  const endpoint = dc("port", "nolia-db-fixture", "5432");
  if (!/^127\.0\.0\.1:\d{2,5}$/u.test(endpoint))
    throw Error("Test-only loopback PostgreSQL required");
  const config = {
    host: "127.0.0.1",
    port: Number(endpoint.split(":")[1]),
    max: 5,
    application_name: "q239-witness",
  };
  const secret = (x) => readSecret(project, x);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 14),
    name = "iam_refactor_test_" + suffix;
  const logins = Object.fromEntries(
    ["api", "worker", "oauth", "mcpGateway"].map((kind) => [
      kind,
      {
        user: "q239_" + kind.toLowerCase() + "_" + suffix,
        password: randomUUID(),
      },
    ]),
  );
  const owner = {
    ...config,
    user: "nolia_fixture",
    password: secret("pg-admin"),
  };
  const ctl = createPostgresDatabase({ ...owner, database: "nolia_fixture" });
  const db = createPostgresDatabase({ ...owner, database: name });
  const api = createPostgresDatabase({
    ...config,
    ...logins.api,
    database: name,
  });
  const worker = createPostgresDatabase({
    ...config,
    ...logins.worker,
    database: name,
  });
  const web = Fastify();
  const http = (actor, path, body) =>
    web.inject({
      method: body ? "POST" : "GET",
      url: "/v1/me/projects" + path,
      headers: {
        cookie: "sid=" + actor,
        "x-nolia-session-view": sessionView({
          userId: actor,
          sessionId: actor,
        }),
        origin: "https://nolia.test",
      },
      ...(body ? { payload: body } : {}),
    });
  const ok = (label) => console.log("PASS " + label);
  const outbox = (t) => new KyselyOutboxWriterAdapter(t);
  const fetchCount = {};
  let refuseDeleteFor = null;
  let heldRead = null;
  const hold = (fragment) => {
    const entered = latch(),
      released = latch();
    heldRead = async (path) => {
      if (path.includes(fragment)) {
        heldRead = null;
        entered.resume();
        await released.promise;
      }
    };
    return { entered: entered.promise, release: released.resume };
  };
  let fetchFault = null,
    checkingTransactions = true;
  const pin = await bootstrap(project);
  const rawFetch = localFetch(project, pin.id),
    base = "http://project-forge:3000/api/v1/",
    org = "nolia-projects";
  async function observed(input, init) {
    const path = new URL(input).pathname,
      kind = (init?.method ?? "GET") + " " + path;
    fetchCount[kind] = (fetchCount[kind] ?? 0) + 1;
    if (checkingTransactions) {
      const obs = (
        await sql`select count(*)::integer as n from pg_stat_activity where usename=${logins.worker.user} and state='idle in transaction'`.execute(
          db,
        )
      ).rows[0];
      assert.equal(
        obs.n,
        0,
        "Provider I/O must not occur in a Worker SQL transaction",
      );
    }
    if (
      refuseDeleteFor &&
      kind === "DELETE /api/v1/admin/users/" + refuseDeleteFor
    ) {
      return new Response(null, { status: 503 });
    }
    const response = await rawFetch(input, init);
    await heldRead?.(path);

    if (fetchFault?.(urlPath(path), init?.method ?? "GET", response.status)) {
      fetchFault = null;
      await response.body?.cancel();
      throw new Error("Simulated lost success response");
    }
    return response;
  }
  function urlPath(x) {
    return x.slice("/api/v1/".length);
  }
  const vault = new CredentialVault(secret("credential-key")),
    forge = new ForgeProvisioner(
      { name: "nolia-project-operator", password: secret("provisioner") },
      org,
      observed,
    );
  const makeWorker = () =>
    new ProjectReconciler(worker, forge, vault, {
      marker: pin.marker,
      orgId: pin.orgId,
    });
  let recon = makeWorker();
  const service = new PrivateProjects(
    new PostgresProjects(api, async () => undefined),
  );
  const users = new KyselyUserAdapter(api, outbox(api)),
    iam = new KyselyAccountDeletionAdapter(
      api,
      outbox,
      projectDeletionDependencies,
    );
  const getSubject = (id) => UserIdentifierValueObject.create(id).value;
  const sessions = new Set();
  let lastGeneration;
  const policy = new KyselyPublishedConfigurationReader(api);
  const makeRequest = (store) =>
    new RequestAccountDeletionUseCase(
      {
        getAccountSecurityPolicy: async () =>
          (await policy.readPublished()).values,
      },
      {
        strong: async (id, session) =>
          sessions.has(id) && session === id
            ? { success: true, value: undefined }
            : { success: false, error: { code: "session.unauthorized" } },
      },
      users,
      new KyselyLoginIdentityAdapter(api, outbox(api)),
      store,
      {
        generate: randomUUID,
        identifier: () => (lastGeneration = randomUUID()),
        hash: (x) => createHash("sha256").update(x).digest("hex"),
      },
      { sendDeletionCancellation: async () => undefined },
      {
        deleteAllForUser: async (id) => {
          sessions.delete(id.value);
        },
      },
    );
  async function request(id, store = iam) {
    return makeRequest(store).execute({
      userId: id,
      sessionId: id,
      password: "fixture only",
      confirmation: "DELETE",
      confirmedGracePeriodDays: (await policy.readPublished()).values.accounts
        .deletionGraceDays,
    });
  }
  async function account(admin = false) {
    const id = UserIdentifierValueObject.generate().value;
    await db
      .insertInto("iam_users")
      .values({
        id,
        role: admin ? "admin" : "user",
        status: "active",
        session_version: 1,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .execute();
    sessions.add(id);
    return id;
  }
  async function pass() {
    await sql`update nw_members set next_run=now() where applied<>epoch`.execute(
      db,
    );
    await sql`update nw_projects set next_run=now() where state<>'available'`.execute(
      db,
    );
    await sql`update nw_mirrors set next_run=now() where needs_check`.execute(
      db,
    );
    await recon.run();
  }
  async function ready(id, actor) {
    for (let i = 0; i < 5; i++) {
      await pass();
      if ((await service.detail(actor, id)).state === "available") return;
    }
    const stats = (
      await sql`select p.state,p.provider_id,p.initial_sha is not null as initial, m.provider_id as mirror,m.active,m.needs_check,m.failure,g.epoch,g.applied from nw_projects p left join nw_members g on g.project_id=p.id and g.subject=p.owner_id left join nw_mirrors m on m.subject=p.owner_id where p.id=${id}`.execute(
        db,
      )
    ).rows;
    throw new Error(
      "Synthetic project failed to reach availability " +
        JSON.stringify(stats) +
        "; last provider requests " +
        JSON.stringify(
          Object.entries(fetchCount)
            .slice(-8)
            .map(([k, v]) => [
              k.replace(/nu-[a-f0-9]+|np-[a-f0-9]+/gu, "fixture"),
              v,
            ]),
        ),
    );
  }
  async function credential(projectId, id) {
    const {
      rows: [r],
    } =
      await sql`select c.sealed,c.epoch,m.provider_id as uid,p.provider_id as rid,p.initial_sha as sha from nw_read_secrets c join nw_projects p on p.id=c.project_id join nw_mirrors m on m.subject=c.subject where c.subject=${id} and c.project_id=${projectId}`.execute(
        worker,
      );
    assert.ok(r, "Confirmed scoped read credential");
    return {
      token: vault.open(
        "read:" + pin.marker + ":" + r.rid + ":" + r.uid + ":" + r.epoch,
        r.sealed,
      ),
      sha: r.sha,
      rid: r.rid,
    };
  }
  const req = (token, path, method = "GET") =>
    rawFetch(base + path, {
      method,
      headers: { Authorization: "token " + token },
    });
  async function untilApplied(projectId, actor, member) {
    for (let i = 0; i < 4; i++) {
      await pass();
      if (
        (await service.detail(actor, projectId)).members.some(
          (x) => x.subject === member && x.state === "active",
        )
      )
        return;
    }
    throw new Error("Grant not confirmed");
  }
  async function waitForLock() {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const x =
        await sql`select from pg_stat_activity where datname=current_database() and usename=${logins.api.user} and wait_event_type='Lock' limit 1`.execute(
          db,
        );
      if (x.rows.length) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(
      "Did not observe the competing request waiting on its SQL lock",
    );
  }
  function latch() {
    let resume;
    const promise = new Promise((resolve) => {
      resume = resolve;
    });
    return { promise, resume };
  }
  async function races(b, kind, deletionFirst) {
    const target = await account();
    await service.identity(target);
    await pass();
    let targetProject;
    if (kind === "transfer") {
      targetProject = await service.create(b, randomUUID(), "Race transfer");
      await ready(targetProject.id, b);
      await service.change(b, targetProject.id, {
        kind: "grant",
        subject: target,
      });
      await untilApplied(targetProject.id, b, target);
      await service.change(b, targetProject.id, {
        kind: "offer-transfer",
        subject: target,
      });
    }
    const entered = latch(),
      proceed = latch(),
      pause = async () => {
        entered.resume();
        await proceed.promise;
      };
    const proj = new PrivateProjects(
      new PostgresProjects(api, async () => {
        if (!deletionFirst) await pause();
      }),
    );
    const deps = {
      ...projectDeletionDependencies,
      hasOwned: async (trx, id) => {
        if (deletionFirst) await pause();
        return projectDeletionDependencies.hasOwned(trx, id);
      },
    };
    const store = new KyselyAccountDeletionAdapter(api, outbox, deps);
    const operation = () =>
      kind === "create"
        ? proj.create(target, randomUUID(), "Race create")
        : proj.change(target, targetProject.id, { kind: "accept-transfer" });
    const own = () =>
      operation().then(
        () => ({ success: true }),
        (e) => ({ success: false, code: e.code }),
      );
    const del = () => request(target, store);
    const first = deletionFirst ? del() : own();
    await entered.promise;
    const second = deletionFirst ? own() : del();
    try {
      await waitForLock();
    } finally {
      proceed.resume();
    }
    const [a, z] = await Promise.all([first, second]);
    if (deletionFirst) {
      assert.equal(a.success, true);
      assert.equal(z.success, false);
      assert.ok(["inactive", "not_found"].includes(z.code));
      assert.equal(
        (
          await sql`select from nw_projects where owner_id=${target}`.execute(
            db,
          )
        ).rows.length,
        0,
      );
    } else {
      assert.equal(a.success, true);
      assert.equal(z.success, false);
      assert.equal(
        z.error.code,
        "account_deletion.project_disposition_required",
      );
      assert.ok(sessions.has(target));
    }
    ok(
      "AC6a: PostgreSQL contention on " +
        kind +
        ", " +
        (deletionFirst ? "deletion" : "ownership") +
        " commits first",
    );
  }
  let created = false;
  try {
    await sql`create database ${sql.id(name)}`.execute(ctl);
    created = true;
    await web.register(authPlugin, {
      sessionCookieName: "sid",
      resolveSession: {
        async execute({ sessionId }) {
          return sessions.has(sessionId)
            ? {
                success: true,
                value: { userId: sessionId, sessionId, role: "user" },
              }
            : { success: false, error: { code: "session.unauthorized" } };
        },
      },
    });
    await web.register(privateProjectRoutes(service, "https://nolia.test"), {
      prefix: "/v1/me/projects",
    });
    await prepareDatabase(db, logins);
    // Exercise the exact candidate migration source over a truly empty installation, then reapply runtime grants.
    const migration =
      projectMigrations["017_create_private_project_workspaces"];
    await migration.down(db);
    await migration.up(db);
    await prepareDatabase(db, logins);
    await verifyRuntimeDatabase(api, "api", logins.api.user);
    await verifyRuntimeDatabase(worker, "worker", logins.worker.user);
    await sql`insert into nw_installation(marker,org_id,admitted) values(${pin.marker},${pin.orgId},true)`.execute(
      db,
    );
    await recon.run();
    await witnessPackagedWorker(project, name, logins.worker);
    await sql`update nw_installation set admitted=false,verified_until=null where singleton`.execute(
      worker,
    );
    await assert.rejects(
      sql`update nw_installation set admitted=true where singleton`.execute(
        worker,
      ),
      (error) => error.code === "42501",
    );
    await sql`update nw_installation set verified_until=now()+interval '30 seconds' where singleton`.execute(
      worker,
    );
    await assert.rejects(service.list(randomUUID()), /inactive/);
    assert.equal(
      (
        await sql`select admitted from nw_installation where singleton`.execute(
          db,
        )
      ).rows[0].admitted,
      false,
    );
    await sql`update nw_installation set admitted=true where singleton`.execute(
      db,
    );
    await recon.run();
    ok(
      "Worker can close and heartbeat but cannot reopen operator-only admission",
    );
    const A = await account(),
      B = await account(),
      admin = await account(true);
    const exports = new KyselyAccountExportAdapter(
      api,
      outbox,
      projectDeletionDependencies.exportFor,
    );
    assert.equal((await exports.readData(A)).projectWorkspace, undefined);
    await assert.rejects(
      migrateDatabase(db, "down"),
      /Database migration failed/,
    );
    for (const id of [A, B, admin]) {
      assert.equal(await service.identity(id), "pending");
      assert.deepEqual(await service.list(id), []);
    }
    await assert.rejects(
      service.create(A, randomUUID(), "Too early"),
      /project.unavailable/,
    );
    await pass();
    const ids = (
      await sql`select provider_id,active from nw_mirrors order by subject`.execute(
        db,
      )
    ).rows;
    assert.equal(ids.length, 3);
    assert.ok(ids.every((x) => x.active && x.provider_id));
    assert.equal(new Set(ids.map((x) => x.provider_id)).size, 3);
    const rights = (
      await sql`select has_table_privilege(current_user,'nw_mirror_secrets','SELECT') as mirror,has_table_privilege(current_user,'nw_read_secrets','SELECT') as token`.execute(
        api,
      )
    ).rows[0];
    assert.deepEqual(rights, { mirror: false, token: false });
    ok(
      "AC1: real ordinary identities and Nolia PostgreSQL roles; API cannot read stored credentials",
    );
    const key = randomUUID(),
      [P, R] = await Promise.all([
        service.create(A, key, "P"),
        service.create(A, key, "P"),
      ]);
    assert.equal(P.id, R.id);
    const createdOverHttp = await http(B, "/", {
      key: randomUUID(),
      name: "Q",
    });
    assert.equal(createdOverHttp.statusCode, 200);
    const Q = createdOverHttp.json().data;
    await assert.rejects(
      service.create(A, key, "Different name"),
      /project.conflict/,
    );
    await assert.rejects(
      service.change(admin, P.id, { kind: "remove", confirmation: P.id }),
      /project.not_found/,
    );
    await assert.rejects(
      service.change(A, P.id, { kind: "withdraw", subject: A }),
      /project.invalid/,
    );
    await assert.rejects(
      service.change(A, P.id, { kind: "offer-transfer", subject: B }),
      /project.invalid/,
    );
    await assert.rejects(
      service.change(A, P.id, { kind: "grant", subject: randomUUID() }),
      /project.invalid/,
    );
    assert.equal((await http(B, "/identity")).json().data, "available");
    assert.deepEqual((await http(admin, "/")).json().data, []);
    assert.equal((await http(admin, "/" + P.id)).statusCode, 404);
    assert.equal(await service.identity(A), "available");
    const category = (await exports.readData(A)).projectWorkspace;
    assert.ok(category.mirror.providerId);
    assert.equal(category.memberships.length, 1);
    assert.equal(category.memberships[0].project_id, P.id);
    assert.deepEqual(Object.keys(category).sort(byName), [
      "memberships",
      "mirror",
    ]);
    assert.deepEqual(Object.keys(category.mirror), ["providerId"]);
    assert.deepEqual(Object.keys(category.memberships[0]).sort(byName), [
      "project_id",
      "role",
      "state",
    ]);
    ok(
      "Own-account export excludes other projects, content and credentials; unchanged Core accounts have no project category; unsafe metadata rollback refuses",
    );
    await assert.rejects(service.detail(B, P.id), /project.not_found/);
    await assert.rejects(service.detail(admin, P.id), /project.not_found/);
    assert.equal((await service.list(admin)).length, 0);
    const refused = await request(A);
    assert.equal(refused.success, false);
    assert.equal(
      refused.error.code,
      "account_deletion.project_disposition_required",
    );
    assert.ok(sessions.has(A));
    assert.equal((await users.findById(getSubject(A))).sessionVersion, 1);
    assert.equal(
      (
        await sql`select from iam_account_deletions where user_id=${A}`.execute(
          db,
        )
      ).rows.length,
      0,
    );
    ok(
      "AC6a: real IAM refuses unresolved pending ownership before changing the original session",
    );
    fetchFault = (p, method, status) =>
      p === "orgs/" + org + "/repos" && method === "POST" && status === 201;
    await ready(P.id, A);
    await ready(Q.id, B);
    await assert.rejects(
      service.change(A, P.id, { kind: "offer-transfer", subject: A }),
      /project.invalid/,
    );
    await assert.rejects(
      service.change(A, P.id, { kind: "offer-transfer", subject: admin }),
      /project.not_found/,
    );
    await assert.rejects(
      service.change(B, P.id, { kind: "accept-transfer" }),
      /project.not_found/,
    );
    assert.equal(fetchFault, null);
    const p = await credential(P.id, A),
      q = await credential(Q.id, B);
    await new OrdinaryRepository(p.token, observed).verify(
      org,
      repoName(P.id),
      p.rid,
      p.sha,
    );
    assert.equal(
      (await req(p.token, "repos/" + org + "/" + repoName(Q.id))).status,
      404,
    );
    const pr = "repos/" + org + "/" + repoName(P.id);
    const write = await rawFetch(base + pr + "/contents/forbidden.txt", {
      method: "POST",
      headers: {
        Authorization: "token " + p.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        content: "eA==",
        message: "Synthetic read-only assertion",
      }),
    });
    assert.equal(write.status, 403);
    assert.equal(
      (await req(p.token, pr + "/contents/forbidden.txt")).status,
      404,
    );
    const files = await (
      await req(p.token, pr + "/git/trees/" + p.sha + "?recursive=true")
    ).json();
    assert.deepEqual(files.tree.map((t) => t.path).sort(byName), [
      "docs",
      "docs/README.md",
      "README.md",
    ]);
    assert.equal(
      (await (await req(p.token, pr + "/git/commits/" + p.sha)).json()).parents
        .length,
      0,
    );
    ok(
      "AC2/AC4: private projects, cross-account/admin exclusion, scope, one initial commit and replay after interrupted external creation",
    );
    assert.equal(
      (await http(A, "/" + P.id + "/changes", { kind: "grant", subject: B }))
        .statusCode,
      200,
    );
    await untilApplied(P.id, A, B);
    const reader = (await http(B, "/" + P.id)).json().data;
    assert.equal(reader.owner, false);
    assert.deepEqual(reader.members, []);
    assert.equal(reader.name, "P");
    assert.equal(reader.state, "available");
    ok(
      "First-party HTTP: private create/list/identity, explicit contribution, reader detail and nonmember refusal use real Project/PostgreSQL/Forgejo",
    );
    const b = await credential(P.id, B);
    await new OrdinaryRepository(b.token, observed).verify(
      org,
      repoName(P.id),
      p.rid,
      p.sha,
    );
    assert.equal(
      (await req(b.token, "repos/" + org + "/" + repoName(Q.id))).status,
      404,
    );
    assert.equal((await req(q.token, pr)).status, 404);
    await service.change(A, P.id, { kind: "withdraw", subject: B });
    await assert.rejects(service.detail(B, P.id), /not_found/);
    await pass();
    assert.ok(
      [401, 403, 404].includes(
        (await req(b.token, pr + "/git/commits/" + p.sha)).status,
      ),
    );
    assert.equal(
      (await http(A, "/" + P.id + "/changes", { kind: "grant", subject: B }))
        .statusCode,
      200,
    );
    await untilApplied(P.id, A, B);
    assert.ok(
      [401, 403, 404].includes(
        (await req(b.token, pr + "/git/commits/" + p.sha)).status,
      ),
    );
    ok(
      "AC3: each read token is bound to one repository, withdrawal is immediate, previous token is not revived on regrant",
    );
    const revisions = await witnessReadB({
      adapter,
      fixture: project,
      db,
      api,
      worker,
      vault,
      pin,
      rawFetch,
      observed,
      service,
      pass,
      untilApplied,
      sessions,
      A,
      B,
      admin,
      P,
      Q,
      p,
      q,
      repoName,
      secret,
      sessionView,
      hold,
      webFactory: async (app, origin, client, sessionBindings) => {
        const resolver = {
          async execute({ sessionId }) {
            const userId =
              sessionBindings?.get(sessionId) ??
              (sessions.has(sessionId) ? sessionId : null);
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
        };
        await app.register(authPlugin, {
          sessionCookieName: "sid",
          resolveSession: resolver,
        });
        await app.register(
          privateProjectRoutes(
            service,
            origin,
            client,
            projectReadSessionStillLive(resolver, "sid"),
          ),
          { prefix: "/v1/me/projects" },
        );
        app.get(
          "/v1/iam/me",
          { preHandler: app.authenticate },
          async (req) => ({
            data: {
              userId: req.auth.userId,
              sessionView: sessionView(req.auth),
              email: null,
              createdAt: "2026-01-01",
              updatedAt: "2026-01-01",
              role: req.auth.role,
              isEmailVerified: false,
              loginIdentifiers: [],
            },
          }),
        );
        app.get(
          "/v1/notifications/unread-count",
          { preHandler: app.authenticate },
          async () => ({ data: { count: 0 } }),
        );
      },
      browser: (options) =>
        process.env.NOLIA239_ADAPTER_SUITE === "1"
          ? Promise.resolve()
          : witnessBrowserB({ ...options, fixture: project }),
    });
    if (revisions && process.env.NOLIA239_ADAPTER_SUITE !== "1")
      await witnessRestoreB({
        fixture: project,
        database: name,
        logins,
        adapter,
        db,
        service,
        pass,
        untilApplied,
        A,
        B,
        P,
        p,
        ...revisions,
      });
    await service.change(A, P.id, { kind: "offer-transfer", subject: B });
    assert.equal((await request(A)).success, false);
    await service.change(B, P.id, { kind: "accept-transfer" });
    assert.equal((await service.detail(B, P.id)).owner, true);
    const current = await credential(P.id, B);
    assert.equal(current.sha, p.sha);
    const first = await request(A);
    assert.equal(first.success, true);
    const old = lastGeneration;
    assert.equal(sessions.has(A), false);
    await assert.rejects(service.list(A), /project.inactive/);
    const removal = await db
      .selectFrom("iam_account_deletions")
      .selectAll()
      .where("user_id", "=", A)
      .executeTakeFirstOrThrow();
    assert.equal(
      await iam.eraseIfDue(removal.id, new Date(Date.now() + 90 * 86400000)),
      null,
    );
    const u = await users.findById(getSubject(A));
    u.cancelDeletion(removal.previous_status);
    assert.equal(
      await iam.cancel({ user: u, requestId: removal.id, now: new Date() }),
      true,
    );
    sessions.add(A);
    assert.equal((await request(A)).success, true);
    const fresh = lastGeneration;
    assert.notEqual(fresh, old);
    assert.equal(
      (
        await db
          .selectFrom("iam_account_deletions")
          .select("id")
          .where("user_id", "=", A)
          .executeTakeFirstOrThrow()
      ).id,
      removal.id,
    );
    assert.equal(
      (
        await sql`update nw_cleanup set verified_at=now(),proof='removed' where subject=${A} and attempt=${old} returning subject`.execute(
          db,
        )
      ).rows.length,
      0,
    );
    await sql`update iam_account_deletions set scheduled_for=now()-interval '1 minute',legal_hold_reason='synthetic hold' where user_id=${A}`.execute(
      db,
    );
    await pass();
    assert.equal(await iam.eraseIfDue(removal.id, new Date()), null);
    await sql`update iam_account_deletions set legal_hold_reason=null where user_id=${A}`.execute(
      db,
    );
    docker(project, ["stop", pin.id]);
    try {
      await assert.rejects(recon.run());
      await assert.rejects(service.list(B), /project.unavailable/);
      assert.equal(await iam.eraseIfDue(removal.id, new Date()), null);
      assert.equal(
        (await users.findById(getSubject(A))).status.value,
        "pending_deletion",
      );
    } finally {
      docker(project, ["start", pin.id]);
    }
    for (let i = 0; i < 50; i++) {
      if (
        docker(project, [
          "inspect",
          "--format",
          "{{.State.Health.Status}}",
          pin.id,
        ]) === "healthy"
      )
        break;
      await new Promise((r) => setTimeout(r, 500));
    }
    recon = makeWorker();
    for (let i = 0; i < 3; i++) {
      await pass();
      if (
        (await sql`select proof from nw_cleanup where subject=${A}`.execute(db))
          .rows[0].proof
      )
        break;
    }

    assert.equal(
      (
        await sql`select proof from nw_cleanup where subject=${A} and attempt=${fresh}`.execute(
          db,
        )
      ).rows[0].proof,
      "removed",
    );
    assert.equal(await iam.eraseIfDue(removal.id, new Date()), A);
    assert.equal(await iam.eraseIfDue(removal.id, new Date()), null);
    assert.equal((await service.detail(B, P.id)).owner, true);
    assert.equal((await credential(P.id, B)).sha, p.sha);
    ok(
      "AC6b: immediate denial, cancelled/reused row, fresh generation, hold, outage, restart, exact cleanup proof, idempotent erase and preserved transferred history",
    );
    assert.throws(
      () => service.change(B, Q.id, { kind: "remove", confirmation: P.id }),
      /invalid/,
    );
    await service.change(B, Q.id, { kind: "remove", confirmation: Q.id });
    await pass();
    await assert.rejects(service.detail(B, Q.id), /not_found/);
    assert.equal((await service.detail(B, P.id)).state, "available");
    ok("Explicit confirmed removal affects only its own synthetic project");
    for (const kind of ["create", "transfer"])
      for (const deletionFirst of [true, false]) {
        await pass();
        await races(B, kind, deletionFirst);
      }
    // Old but non-actionable cleanup rows must not consume the bounded actionable batch.
    const stuck = await account(),
      healthy = await account(),
      blocked = [];
    for (let i = 0; i < 8; i++) {
      blocked.push(await account());
    }
    for (const id of [stuck, healthy, ...blocked]) {
      await service.identity(id);
    }
    for (let i = 0; i < 3; i++) {
      await pass();
    }
    for (const id of [stuck, healthy, ...blocked]) {
      assert.equal((await request(id)).success, true);
    }
    for (let i = 0; i < 3; i++) {
      await pass();
    }
    const blockedInfo =
      await sql`select subject,marker from nw_mirrors where subject=any(${[stuck, healthy, ...blocked]}::uuid[])`.execute(
        db,
      );
    refuseDeleteFor = mirrorLogin(
      blockedInfo.rows.find((x) => x.subject === stuck).marker,
    );
    for (const id of blocked) {
      await sql`update nw_mirrors set needs_check=true,next_run=now()+interval '10 minutes' where subject=${id}`.execute(
        db,
      );
    }
    await sql`update iam_account_deletions set scheduled_for=now()-interval '30 minutes' where user_id=any(${blocked}::uuid[])`.execute(
      db,
    );
    await sql`update iam_account_deletions set scheduled_for=now()-interval '20 minutes' where user_id=${stuck}`.execute(
      db,
    );
    await sql`update iam_account_deletions set scheduled_for=now()-interval '10 minutes' where user_id=${healthy}`.execute(
      db,
    );
    await sql`update nw_cleanup set next_run=now()-interval '2 minutes' where subject=${stuck}`.execute(
      db,
    );
    await recon.run();
    const proof = async (id) =>
      (
        await sql`select proof,failure_count,next_run>now() as backed_off from nw_cleanup where subject=${id}`.execute(
          db,
        )
      ).rows[0];
    const reqId = async (id) =>
      (
        await sql`select id from iam_account_deletions where user_id=${id}`.execute(
          db,
        )
      ).rows[0].id;
    assert.deepEqual(await proof(stuck), {
      proof: null,
      failure_count: 1,
      backed_off: true,
    });
    assert.equal(await iam.eraseIfDue(await reqId(stuck), new Date()), null);
    for (const id of blocked) {
      assert.equal((await proof(id)).proof, null);
    }
    assert.equal((await proof(healthy)).proof, "removed");
    assert.ok(await iam.eraseIfDue(await reqId(healthy), new Date()));
    refuseDeleteFor = null;
    await sql`update nw_cleanup set next_run=now() where subject=${stuck}`.execute(
      db,
    );
    await recon.run();
    assert.equal((await proof(stuck)).proof, "removed");
    assert.ok(await iam.eraseIfDue(await reqId(stuck), new Date()));
    ok(
      "Fair per-attempt backoff: eight unavailable old rows and one provider refusal do not starve a healthy erasure; isolated retry completes",
    );
  } finally {
    await web.close();
    await Promise.all([worker.destroy(), api.destroy(), db.destroy()]);
    try {
      if (created) {
        await sql`drop database if exists ${sql.id(name)}`.execute(ctl);
        for (const l of Object.values(logins))
          await sql`drop role if exists ${sql.id(l.user)}`.execute(ctl);
      }
    } finally {
      await ctl.destroy();
    }
  }
}
export async function runDisposableQualification(adapter, packaged = true) {
  await withDisposableProjectFixture(
    (project) => runQualification(project, adapter),
    packaged,
  );
}
if (process.env.VITEST) {
  const { it } = await import("vitest");
  // Both the HTTP integration and adapter source-coverage journeys use new disposable resources.
  it.skipIf(
    process.env.NOLIA239_PROJECT_QUALIFICATION !== "1" ||
      process.env.NOLIA239_ADAPTER_SUITE === "1",
  )(
    "qualifies the private project HTTP and account lifecycle against the local synthetic provider",
    async () => runDisposableQualification(installedAdapter, false),
    600_000,
  );
}
