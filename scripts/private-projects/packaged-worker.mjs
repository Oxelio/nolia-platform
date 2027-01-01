/** Candidate image and dedicated synthetic database only. Do not start API/Web placeholders. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
const io = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
const docker = (args) => execFileSync("docker", args, io).trim();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
export async function witnessPackagedWorker(
  repo,
  project,
  dir,
  database,
  worker,
) {
  const image = process.env.NOLIA239_WORKER_IMAGE;
  if (!image) {
    return false;
  }
  assert.match(project, /^nolia239-[a-z0-9-]+$/u);
  assert.match(image, /^architecture-web-worker:nolia239-[a-z0-9-]+$/u);
  process.env.NOLIA239_FIXTURE_NAME = project;
  const files = [
    "-p",
    project,
    "-f",
    resolve(repo, "compose.private-projects-worker-fixture.yml"),
  ];
  const overlay = [
    ...files,
    "-f",
    resolve(repo, "compose.private-projects.yml"),
  ];
  const dc = (spec, ...args) => docker(["compose", ...spec, ...args]);
  const envPath = join(dir, "worker.env");
  writeFileSync(
    envPath,
    [
      "WORKER_DATABASE_HOST=nolia-db-fixture",
      "WORKER_DATABASE_PORT=5432",
      "WORKER_DATABASE_NAME=" + database,
      "WORKER_DATABASE_USER=" + worker.user,
      "WORKER_DATABASE_PASSWORD=" + worker.password,
      "WORKER_SMTP_HOST=unused.invalid",
      "WORKER_SMTP_PORT=1025",
      "WORKER_SMTP_USERNAME=synthetic",
      "WORKER_SMTP_PASSWORD=synthetic",
      "WORKER_SMTP_FROM_ADDRESS=fixture@projects.invalid",
      "WORKER_NOTIFICATION_CHANNELS=email",
    ].join("\n") + "\n",
    { flag: "wx", mode: 0o600 },
  );
  const script = resolve(
    repo,
    "deployment/private-projects/project-worker-secrets.sh",
  );
  // Real Linux inode ownership. Simulate an installer UID that differs from the Worker; no actual secrets.
  docker([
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
  for (const spec of [files, overlay]) {
    const enabled = spec === overlay;
    const config = JSON.parse(dc(spec, "config", "--format", "json"));
    assert.equal(
      (config.services.worker.environment ?? {}).NOLIA_PROJECT_QUALIFICATION,
      enabled ? "1" : undefined,
    );
    if (enabled) {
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
      dc(
        spec,
        "up",
        "--no-deps",
        "-d",
        "--pull",
        "never",
        "project-worker-credentials",
      );
      let projected = false;
      for (let i = 0; i < 30; i++) {
        const id = dc(
          spec,
          "ps",
          "--all",
          "--quiet",
          "project-worker-credentials",
        );
        if (id) {
          const state = docker([
            "inspect",
            "--format",
            "{{.State.Status}}:{{.State.ExitCode}}",
            id,
          ]);
          if (state.startsWith("exited:")) {
            assert.equal(state, "exited:0");
            projected = true;
            break;
          }
        }
        await delay(400);
      }
      assert.ok(projected, "Worker projection did not finish");
    }
    dc(
      spec,
      "up",
      "--no-deps",
      "--force-recreate",
      "-d",
      "--pull",
      "never",
      "worker",
    );
    const id = dc(spec, "ps", "--quiet", "worker");
    try {
      const expected = enabled
        ? ["audit", "notifications", "outbox", "projects"]
        : ["audit", "notifications", "outbox"];
      let good = false;
      for (let i = 0; i < 95; i++) {
        const records = docker(["logs", "--tail", "150", id])
          .split("\n")
          .flatMap((x) => {
            try {
              return [JSON.parse(x)];
            } catch {
              return [];
            }
          });
        good =
          records.some(
            (r) =>
              r.event === "worker.heartbeat" &&
              JSON.stringify(Object.keys(r.loops ?? {}).sort()) ===
                JSON.stringify(expected) &&
              Object.values(r.loops).every(
                (l) => l.lastCompletedAt && l.consecutiveFailures === 0,
              ),
          ) && records.some((r) => r.event === "worker.progress");
        if (good) {
          break;
        }
        await delay(500);
      }
      assert.ok(
        good,
        "Expected fresh packaged heartbeat and progress: " + expected.join(","),
      );
      if (enabled) {
        docker([
          "exec",
          id,
          "/nodejs/bin/node",
          "-e",
          'const fs=require("node:fs"); if(process.getuid()!==65532)process.exit(1); for(const k of ["project_installation","project_admin","project_key","project_org_id"]){const p="/run/nolia-project-secrets/"+k; if(fs.statSync(p).uid!==65532||fs.statSync(p).mode%512!==256||!fs.readFileSync(p).length)process.exit(2);}',
        ]);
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
      dc(spec, "stop", "worker");
      dc(spec, "rm", "-f", "worker");
    }
  }
  unlinkSync(envPath);
  return true;
}
