/** Run and retire only this locally bound, newly generated qualification fixture. */
import { randomUUID } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootstrap } from "./bootstrap.mjs";
import {
  compose,
  docker,
  fixtureName,
  requireFixtureDirectory,
  readSecret,
} from "./fixture-runtime.mjs";
import { preparePrivateProjects } from "./prepare.mjs";

const imageName = (project) => "architecture-web-worker:" + project;
const imageLabel = (project) => "nolia.private-project-fixture=" + project;
function taggedImages(project, owned = false) {
  return docker(project, [
    "image",
    "ls",
    "--filter",
    "reference=" + imageName(project),
    ...(owned ? ["--filter", "label=" + imageLabel(project)] : []),
    "--format",
    "{{.Repository}}:{{.Tag}}",
  ]).split("\n");
}
function buildCandidate(project, state) {
  if (taggedImages(project).includes(imageName(project))) {
    throw new Error("Disposable candidate image tag already exists");
  }
  state.buildAttempted = true;
  docker(project, [
    "build",
    "--quiet",
    "--file",
    "apps/worker/Dockerfile",
    "--tag",
    imageName(project),
    "--label",
    imageLabel(project),
    ".",
  ]);
  state.workerReady = true;
  process.env.NOLIA239_WORKER_IMAGE = imageName(project);
}
function removeWorker(project, dir) {
  const workerPath = join(dir, "worker.env");
  if (!existsSync(workerPath)) {
    writeFileSync(workerPath, "WORKER_NOTIFICATION_CHANNELS=email\n", {
      flag: "wx",
      mode: 0o600,
    });
  }
  docker(
    project,
    [
      "compose",
      "-p",
      project,
      "-f",
      "compose.private-projects-worker-fixture.yml",
      "-f",
      "compose.private-projects.yml",
      "rm",
      "--stop",
      "--force",
      "worker",
      "project-worker-credentials",
    ],
    { image: imageName(project) },
  );
}
function removeResource(project, kind, suffix) {
  const name = project + suffix;
  const resources = docker(project, [
    kind,
    "ls",
    "--filter",
    "label=com.docker.compose.project=" + project,
    "--format",
    "{{.Name}}",
  ]).split("\n");
  if (resources.includes(name)) docker(project, [kind, "rm", name]);
}
function retireImage(project) {
  if (taggedImages(project, true).includes(imageName(project))) {
    docker(project, ["image", "rm", imageName(project)]);
  }
  if (taggedImages(project).includes(imageName(project))) {
    throw new Error("Unverified disposable image tag preserved");
  }
}
function cleanupFixture(project, dir, state) {
  const operations = [
    ...(state.workerReady ? [() => removeWorker(project, dir)] : []),
    () => compose(project, ["down", "--volumes"], { testDatabase: true }),
    () => removeResource(project, "volume", "_project-worker-secrets"),
    () => removeResource(project, "volume", "_project-reader"),
    () => removeResource(project, "network", "_default"),
    ...(state.buildAttempted ? [() => retireImage(project)] : []),
  ];
  const errors = [];
  for (const operation of operations) {
    try {
      operation();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) {
    // Preserve the private material if teardown cannot be verified.
    throw new AggregateError(
      errors,
      "Disposable project fixture cleanup failed",
    );
  }
  rmSync(requireFixtureDirectory(project), { recursive: true });
}
function restoreEnvironment(prior, priorImage) {
  if (prior === undefined) delete process.env.NOLIA_PROJECT_SECRETS;
  else process.env.NOLIA_PROJECT_SECRETS = prior;
  if (priorImage === undefined) delete process.env.NOLIA239_WORKER_IMAGE;
  else process.env.NOLIA239_WORKER_IMAGE = priorImage;
}
export async function withDisposableProjectFixture(
  exercise,
  packaged = true,
  pairedRestore,
) {
  const project = fixtureName(
    "nolia239-" + randomUUID().replaceAll("-", "").slice(0, 20),
  );
  const dir = preparePrivateProjects(project);
  const prior = process.env.NOLIA_PROJECT_SECRETS;
  const priorImage = process.env.NOLIA239_WORKER_IMAGE;
  const state = { buildAttempted: false, workerReady: false };
  process.env.NOLIA_PROJECT_SECRETS = dir;
  delete process.env.NOLIA239_WORKER_IMAGE;
  try {
    if (pairedRestore) {
      const files = [
        "installation",
        "pg-admin",
        "pg-app",
        "credential-key",
        "forge-secret",
        "forge-internal",
        "provisioner",
        "org-id",
      ];
      if (
        packaged ||
        Object.keys(pairedRestore.material).length !== files.length
      )
        throw Error("Invalid disposable paired restore");
      for (const file of files) {
        writeFileSync(join(dir, file), pairedRestore.material[file] + "\n", {
          mode: 0o600,
          ...(file === "org-id" ? { flag: "wx" } : { flag: "w" }),
        });
        readSecret(project, file);
      }
      compose(
        project,
        [
          "up",
          "--detach",
          "--wait",
          "--wait-timeout",
          "120",
          "project-forge-db",
          "nolia-db-fixture",
        ],
        { testDatabase: true },
      );
      compose(project, ["up", "--no-start", "--no-deps", "project-forge"], {
        testDatabase: true,
      });
      await pairedRestore.restore(project);
      compose(
        project,
        ["up", "--detach", "--wait", "--wait-timeout", "120", "project-forge"],
        { testDatabase: true },
      );
    } else {
      compose(project, ["up", "--detach", "--wait", "--wait-timeout", "120"], {
        testDatabase: true,
      });
    }
    await bootstrap(project);
    if (packaged) buildCandidate(project, state);
    await exercise(project);
  } finally {
    try {
      cleanupFixture(project, dir, state);
    } finally {
      restoreEnvironment(prior, priorImage);
    }
  }
}
