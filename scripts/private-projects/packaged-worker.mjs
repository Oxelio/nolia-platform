/** Candidate image and dedicated synthetic database only. Do not start API/Web placeholders. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  docker,
  containerId,
  fixtureName,
  requireFixtureDirectory,
  repositoryRoot,
  byName,
} from "./fixture-runtime.mjs";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
function writeWorkerEnvironment(dir, database, worker) {
  assert.match(database, /^iam_refactor_test_[a-f\d]{14}$/u);
  assert.match(worker.user, /^q239_worker_[a-f\d]{14}$/u);
  assert.match(worker.password, /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/u);
  const path = join(dir, "worker.env");
  writeFileSync(
    path,
    [
      "WORKER_DATABASE_HOST=nolia-db-fixture",
      "WORKER_DATABASE_PORT=5432",
      "WORKER_DATABASE_NAME=" + database,
      "WORKER_DATABASE_USER=" + worker.user,
      "WORKER_DATABASE_PASSWORD=" + worker.password,
      "WORKER_SMTP_HOST=unused.invalid",
      "WORKER_SMTP_PORT=1025",
      "WORKER_SMTP_USERNAME=synthetic",
      "WORKER_SMTP_PASSWORD=" + randomUUID(),
      "WORKER_SMTP_FROM_ADDRESS=fixture@projects.invalid",
      "WORKER_NOTIFICATION_CHANNELS=email",
    ].join("\n") + "\n",
    { flag: "wx", mode: 0o600 },
  );
  return path;
}
function witnessLinuxOwnership(run) {
  const script = join(
    repositoryRoot,
    "deployment/private-projects/project-worker-secrets.sh",
  );
  run([
    "run",
    "--rm",
    "--network",
    "none",
    "--mount",
    "type=bind,source=" + script + ",target=/project.sh,readonly",
    "--entrypoint",
    "/bin/sh",
    "postgres:18.4-alpine3.24",
    "-eu",
    "-c",
    'mkdir -p /run/secrets /projected; chmod 755 /run/secrets; for f in project_installation project_admin project_key project_org_id; do echo synthetic > /run/secrets/$f; chown 12345:12345 /run/secrets/$f; chmod 600 /run/secrets/$f; done; if command -v su-exec >/dev/null; then as=su-exec; else as=gosu; fi; if $as 65532:65532 test -r /run/secrets/project_key; then exit 13; fi; sh /project.sh; $as 65532:65532 test -r /projected/project_key; if $as 23456:23456 test -r /projected/project_key; then exit 14; fi; test "$(stat -c %u:%g:%a /projected/project_key)" = 65532:65532:400',
  ]);
  console.log(
    "PASS Linux 0600 operator UID 12345 is unreadable by Worker before projection; only UID 65532 can read projected files",
  );
}
function checkConfiguration(config, enabled) {
  assert.equal(
    config.services.worker.environment?.NOLIA_PROJECT_QUALIFICATION,
    enabled ? "1" : undefined,
  );
  if (!enabled) return;
  for (const service of ["api", "web"]) {
    assert.ok(
      !(config.services[service].secrets ?? []).some((x) =>
        String(x.source ?? x).startsWith("project_"),
      ),
    );
    assert.ok(
      !(config.services[service].volumes ?? []).some(
        (x) => x.target === "/run/nolia-project-secrets",
      ),
    );
  }
  assert.equal((config.services.worker.secrets ?? []).length, 0);
  assert.ok(
    config.services.worker.volumes.some(
      (v) => v.target === "/run/nolia-project-secrets" && v.read_only,
    ),
  );
}
async function startProjection(dc, run) {
  dc("up", "--no-deps", "-d", "--pull", "never", "project-worker-credentials");
  for (let i = 0; i < 30; i++) {
    const raw = dc("ps", "--all", "--quiet", "project-worker-credentials");
    if (raw) {
      const state = run([
        "inspect",
        "--format",
        "{{.State.Status}}:{{.State.ExitCode}}",
        containerId(raw),
      ]);
      if (state.startsWith("exited:")) {
        assert.equal(state, "exited:0");
        return;
      }
    }
    await delay(400);
  }
  throw new Error("Worker projection did not finish");
}
export function readyWorkerLogs(log, expected) {
  const records = log.split("\n").flatMap((x) => {
    try {
      return [JSON.parse(x)];
    } catch {
      return [];
    }
  });
  return (
    records.some(
      (r) =>
        r?.event === "worker.heartbeat" &&
        JSON.stringify(Object.keys(r.loops ?? {}).sort(byName)) ===
          JSON.stringify(expected) &&
        Object.values(r.loops).every(
          (l) => l.lastCompletedAt && l.consecutiveFailures === 0,
        ),
    ) && records.some((r) => r?.event === "worker.progress")
  );
}
async function waitReady(run, id, expected) {
  for (let i = 0; i < 95; i++) {
    if (readyWorkerLogs(run(["logs", "--tail", "150", id]), expected)) {
      return;
    }
    await delay(500);
  }
  throw new Error(
    "Expected fresh packaged heartbeat and progress: " + expected.join(","),
  );
}
function verifyProjectedReader(run, id) {
  run([
    "exec",
    id,
    "/nodejs/bin/node",
    "-e",
    'const fs=require("node:fs"); if(process.getuid()!==65532)process.exit(1); for(const k of ["project_installation","project_admin","project_key","project_org_id"]){const p="/run/nolia-project-secrets/"+k; if(fs.statSync(p).uid!==65532||fs.statSync(p).mode%512!==256||!fs.readFileSync(p).length)process.exit(2);}',
  ]);
}
async function witnessMode(dc, run, enabled) {
  checkConfiguration(JSON.parse(dc("config", "--format", "json")), enabled);
  if (enabled) {
    await startProjection(dc, run);
  }
  dc("up", "--no-deps", "--force-recreate", "-d", "--pull", "never", "worker");
  try {
    const id = containerId(dc("ps", "--quiet", "worker"));
    const expected = enabled
      ? ["audit", "notifications", "outbox", "projects"]
      : ["audit", "notifications", "outbox"];
    await waitReady(run, id, expected);
    if (enabled) {
      verifyProjectedReader(run, id);
    }
    console.log(
      "PASS Packaged Worker Linux container: " +
        expected.join(",") +
        " all completed and progress; " +
        (enabled
          ? "project credentials projected only for intended UID"
          : "default Core mode"),
    );
  } finally {
    dc("stop", "worker");
    dc("rm", "--force", "worker");
  }
}
export async function witnessPackagedWorker(raw, database, worker) {
  const image = process.env.NOLIA239_WORKER_IMAGE;
  if (!image) return false;
  const project = fixtureName(raw),
    dir = requireFixtureDirectory(project);
  if (image !== "architecture-web-worker:" + project)
    throw new Error("Expected fixture-specific candidate image");
  const run = (args) => docker(project, args, { image });
  const files = [
    "-p",
    project,
    "-f",
    join(repositoryRoot, "compose.private-projects-worker-fixture.yml"),
  ];
  const overlay = [
    ...files,
    "-f",
    join(repositoryRoot, "compose.private-projects.yml"),
  ];
  const envPath = writeWorkerEnvironment(dir, database, worker);
  try {
    witnessLinuxOwnership(run);
    await witnessMode(
      (...args) => run(["compose", ...files, ...args]),
      run,
      false,
    );
    await witnessMode(
      (...args) => run(["compose", ...overlay, ...args]),
      run,
      true,
    );
    return true;
  } finally {
    unlinkSync(envPath);
  }
}
