/** AC7: paired, quiescent synthetic snapshots into independent labelled installations.
 * All archives and credential material remain in process memory or the private fixture directory.
 * No general restore CLI, no caller-selected Docker resources, no production data. */
import assert from "node:assert/strict";
import { sql } from "kysely";
import {
  createPostgresDatabase,
  verifyRuntimeDatabase,
} from "@architecture/postgres-runtime";
import { prepareDatabase } from "@architecture/postgres-runtime/preparation";
import {
  bootstrap,
  forgeContainer,
  localFetch,
} from "../../../scripts/private-projects/bootstrap.mjs";
import {
  compose,
  docker,
  containerId,
  readSecret,
} from "../../../scripts/private-projects/fixture-runtime.mjs";
import { withDisposableProjectFixture } from "../../../scripts/private-projects/fixture-lifecycle.mjs";
const keys = [
  "installation",
  "pg-admin",
  "pg-app",
  "credential-key",
  "forge-secret",
  "forge-internal",
  "provisioner",
  "org-id",
];
const services = ["nolia-db-fixture", "project-forge-db"];
function verifiedContainer(project, service) {
  assert.ok(services.includes(service));
  const id = containerId(
    compose(project, ["ps", "-q", service], { testDatabase: true }),
  );
  const labels = JSON.parse(docker(project, ["inspect", id]))[0].Config.Labels;
  assert.equal(labels["com.docker.compose.project"], project);
  assert.equal(labels["com.docker.compose.service"], service);
  return id;
}
function pg(project, service, command, { input } = {}) {
  return docker(
    project,
    ["exec", "-i", verifiedContainer(project, service), ...command],
    { input, preserveWhitespace: true },
  );
}
function volume(project) {
  const name = project + "_project-forge-data";
  const list = JSON.parse(docker(project, ["volume", "inspect", name]));
  assert.equal(list.length, 1);
  assert.equal(list[0].Name, name);
  assert.equal(list[0].Labels["com.docker.compose.project"], project);
  assert.equal(
    list[0].Labels["com.docker.compose.volume"],
    "project-forge-data",
  );
  return name;
}
function archive(project, restore) {
  const name = volume(project),
    restoring = restore !== undefined;
  const args = [
    "run",
    "--rm",
    "-i",
    "--network",
    "none",
    "--label",
    "nolia.private-project-fixture=" + project,
    "--mount",
    "type=volume,source=" +
      name +
      ",target=/fixture" +
      (restoring ? "" : ",readonly"),
    "--entrypoint",
    "/bin/sh",
    "postgres:18.4-alpine3.24",
    "-eu",
    "-c",
    restoring
      ? 'test -z "$(ls -A /fixture)"; base64 -d | tar -xzpf - -C /fixture'
      : "tar -czf - -C /fixture . | base64 -w 0",
  ];
  return docker(project, args, { input: restore, preserveWhitespace: true });
}
async function capture(project, database) {
  // No API/browser, no background Project reconciler; only the test controls mutations.
  const forge = forgeContainer(project);
  docker(project, ["stop", forge]);
  try {
    return {
      material: Object.fromEntries(
        keys.map((k) => [k, readSecret(project, k)]),
      ),
      nolia: pg(project, "nolia-db-fixture", [
        "pg_dump",
        "-U",
        "nolia_fixture",
        "-d",
        database,
        "--no-owner",
        "--no-acl",
      ]),
      forge: pg(project, "project-forge-db", [
        "pg_dump",
        "-U",
        "nolia_forge",
        "-d",
        "nolia_forge",
        "--no-owner",
        "--no-acl",
      ]),
      git: archive(project),
    };
  } finally {
    compose(
      project,
      ["up", "--detach", "--wait", "--wait-timeout", "120", "project-forge"],
      { testDatabase: true },
    );
  }
}
async function restoreStores(project, snapshot, database) {
  // Fresh provider/Nolia DB containers only. API and Worker cannot start in this fixture profile.
  pg(project, "nolia-db-fixture", [
    "createdb",
    "-U",
    "nolia_fixture",
    database,
  ]);
  pg(
    project,
    "nolia-db-fixture",
    [
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "nolia_fixture",
      "-d",
      database,
    ],
    { input: snapshot.nolia },
  );
  // A restored true flag is not an admission decision. Close BEFORE starting Forgejo, API or Worker traffic.
  pg(project, "nolia-db-fixture", [
    "psql",
    "-X",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "nolia_fixture",
    "-d",
    database,
    "-c",
    "update nw_installation set admitted=false,verified_until=null",
  ]);
  pg(
    project,
    "project-forge-db",
    [
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "nolia_forge",
      "-d",
      "nolia_forge",
    ],
    { input: snapshot.forge },
  );
  archive(project, snapshot.git);
}
export async function witnessRestoreB({
  fixture,
  database,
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
  first,
  second,
}) {
  const wanted = async (connection) =>
    (
      await sql`select desired,epoch from nw_members where project_id=${P.id} and subject=${B}`.execute(
        connection,
      )
    ).rows[0];
  const before = await capture(fixture, database);
  await pass();
  await service.change(A, P.id, { kind: "withdraw", subject: B });
  await pass();
  const witness = await wanted(db);
  assert.equal(witness.desired, false); // Current authority proof remains outside both restored databases.
  const after = await capture(fixture, database);
  await pass();
  async function verify(snapshot, current) {
    await withDisposableProjectFixture(
      async (restored) => {
        assert.notEqual(restored, fixture);
        const endpoint = compose(
          restored,
          ["port", "nolia-db-fixture", "5432"],
          { testDatabase: true },
        );
        assert.match(endpoint, /^127\.0\.0\.1:\d{2,5}$/u);
        const common = {
          host: "127.0.0.1",
          port: Number(endpoint.split(":")[1]),
          database,
          max: 4,
        };
        const owner = createPostgresDatabase({
          ...common,
          user: "nolia_fixture",
          password: readSecret(restored, "pg-admin"),
        });
        const api = createPostgresDatabase({ ...common, ...logins.api }),
          worker = createPostgresDatabase({ ...common, ...logins.worker });
        try {
          await prepareDatabase(owner, logins);
          await verifyRuntimeDatabase(api, "api", logins.api.user);
          await verifyRuntimeDatabase(worker, "worker", logins.worker.user);
          const pin = await bootstrap(restored),
            vault = new adapter.CredentialVault(
              readSecret(restored, "credential-key"),
            );
          const fetcher = localFetch(restored, pin.id),
            forge = new adapter.ForgeProvisioner(
              {
                name: "nolia-project-operator",
                password: readSecret(restored, "provisioner"),
              },
              "nolia-projects",
              fetcher,
            );
          const reconciler = new adapter.ProjectReconciler(
            worker,
            forge,
            vault,
            pin,
          );
          const projects = new adapter.PostgresProjects(
            api,
            async () => undefined,
          );
          const query = () =>
            sql`select admitted,verified_until from nw_installation where singleton`.execute(
              owner,
            );
          await reconciler.run();
          assert.equal((await query()).rows[0].admitted, false);
          await assert.rejects(projects.list(A), /unavailable/);
          await assert.rejects(
            sql`update nw_installation set admitted=true where singleton`.execute(
              worker,
            ),
            (error) => error.code === "42501",
          );
          const restoredGrant = await wanted(owner);
          const repository = (
            await sql`select provider_id,initial_sha from nw_projects where id=${P.id}`.execute(
              owner,
            )
          ).rows[0];
          assert.equal(repository.provider_id, p.rid);
          assert.equal(repository.initial_sha, p.sha);
          const raw = (
            await sql`select c.sealed,c.epoch,m.provider_id as mirror from nw_read_secrets c join nw_mirrors m on m.subject=c.subject where c.subject=${A} and c.project_id=${P.id}`.execute(
              worker,
            )
          ).rows[0];
          const token = vault.open(
            "read:" +
              pin.marker +
              ":" +
              p.rid +
              ":" +
              raw.mirror +
              ":" +
              raw.epoch,
            raw.sealed,
          );
          const objects = () =>
            new adapter.RepositoryObjects(
              token,
              P.id,
              p.rid,
              "nolia-projects",
              // Repository marker is part of the restored installation's local mapping.
              marker,
              pin.orgId,
              fetcher,
            );
          const marker = (
            await sql`select marker from nw_projects where id=${P.id}`.execute(
              owner,
            )
          ).rows[0].marker;
          const old = await objects().execute({
            kind: "file",
            repository: p.rid,
            commit: first,
            path: "docs/nested/guide.md",
          });
          const latest = await objects().execute({
            kind: "file",
            repository: p.rid,
            commit: second,
            path: "docs/nested/guide.md",
          });
          assert.equal(old.kind, "text");
          assert.equal(latest.kind, "text");
          assert.notEqual(old.text, latest.text);
          if (!current) {
            assert.equal(restoredGrant.desired, true);
            assert.ok(restoredGrant.epoch < witness.epoch);
            // Both stores and history genuinely agree at the older point, but current authority doesn't.
            const stale = (
              await sql`select c.sealed,c.epoch,m.provider_id as mirror from nw_read_secrets c join nw_mirrors m on m.subject=c.subject where c.subject=${B} and c.project_id=${P.id}`.execute(
                worker,
              )
            ).rows[0];
            const staleToken = vault.open(
              "read:" +
                pin.marker +
                ":" +
                p.rid +
                ":" +
                stale.mirror +
                ":" +
                stale.epoch,
              stale.sealed,
            );
            await new adapter.OrdinaryRepository(staleToken, fetcher).verify(
              "nolia-projects",
              adapter.repoName(P.id),
              p.rid,
              second,
            );
            await reconciler.run();
            assert.equal((await query()).rows[0].admitted, false);
            await assert.rejects(projects.detail(B, P.id), /unavailable/);
            console.log(
              "PASS AC7 consistent pre-withdrawal pair remains closed: current revocation proof does not match",
            );
            return;
          }
          assert.deepEqual(restoredGrant, witness);
          // Current witness and actual provider ACL must agree; the operator alone reopens.
          const revoked = (
            await sql`select from nw_read_secrets where project_id=${P.id} and subject=${B}`.execute(
              worker,
            )
          ).rows;
          assert.equal(revoked.length, 0);
          const mirror = (
            await sql`select marker from nw_mirrors where subject=${B}`.execute(
              owner,
            )
          ).rows[0].marker;
          const response = await fetcher(
            "http://project-forge:3000/api/v1/repos/nolia-projects/" +
              adapter.repoName(P.id) +
              "/collaborators/" +
              adapter.mirrorLogin(mirror),
            {
              headers: {
                Authorization:
                  "Basic " +
                  Buffer.from(
                    "nolia-project-operator:" +
                      readSecret(restored, "provisioner"),
                  ).toString("base64"),
              },
            },
          );
          assert.equal(response.status, 404);
          await sql`update nw_installation set admitted=true where singleton`.execute(
            owner,
          );
          await reconciler.run();
          assert.equal((await projects.detail(A, P.id)).state, "available");
          await assert.rejects(projects.detail(B, P.id), /not_found/);
          const socket = (await import("node:path")).join(
            (
              await import("../../../scripts/private-projects/fixture-runtime.mjs")
            ).requireFixtureDirectory(restored),
            "restore.sock",
          );
          const stop = await adapter.serveRepositoryReads(
            new adapter.PrivateRepositoryReader(worker, vault, pin, fetcher),
            socket,
          );
          try {
            const client = new adapter.RepositoryReaderClient(api, socket);
            const query = {
              kind: "file",
              repository: p.rid,
              commit: second,
              path: "docs/nested/guide.md",
            };
            assert.equal(
              (await client.read(A, P.id, query, () => Promise.resolve(true)))
                .text,
              latest.text,
            );
            await assert.rejects(
              client.read(B, P.id, query, () => Promise.resolve(true)),
              /not_found/,
            );
          } finally {
            await stop();
          }
          console.log(
            "PASS AC7 independent paired restore: repository identity and both immutable revisions, explicit current-authority operator admission, withdrawn reader still denied",
          );
        } finally {
          await Promise.all([worker.destroy(), api.destroy(), owner.destroy()]);
        }
      },
      false,
      {
        material: snapshot.material,
        restore: (project) => restoreStores(project, snapshot, database),
      },
    );
  }
  await verify(before, false);
  await verify(after, true);
  // Restore neither source data nor old grants; explicitly issue the next authorized SYNTHETIC test grant.
  await service.change(A, P.id, { kind: "grant", subject: B });
  await untilApplied(P.id, A, B);
}
