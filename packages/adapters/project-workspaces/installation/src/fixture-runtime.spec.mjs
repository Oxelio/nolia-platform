import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fixtureName,
  fixtureDirectory,
  containerId,
  readSecret,
  requireFixtureDirectory,
  runFixed,
  byName,
  docker,
} from "../../../../../scripts/private-projects/fixture-runtime.mjs";
import { preparePrivateProjects } from "../../../../../scripts/private-projects/prepare.mjs";
import { readyWorkerLogs } from "../../../../../scripts/private-projects/packaged-worker.mjs";
describe("disposable fixture authority", () => {
  it.each([
    "--project=x",
    "nolia239-../else",
    "nolia239-",
    "nolia239-../../user",
    "nolia239-a\n",
    "other-project",
    "nolia239-a".repeat(10),
  ])("rejects malformed or out-of-scope project %s", (value) => {
    expect(() => fixtureName(value)).toThrow();
    expect(() => fixtureDirectory(value)).toThrow();
  });
  it.each(["--privileged", "../x", "a".repeat(65), "not-a-hash", ""])(
    "refuses arbitrary container id %s",
    (id) => expect(() => containerId(id)).toThrow(),
  );
  it("accepts only a supported fixed command and never starts a process for injected argument text", () => {
    expect(() => runFixed("unknown", [])).toThrow(
      "Invalid fixed fixture command",
    );
    expect(() => runFixed("docker", ["version", "\n--context"])).toThrow(
      "Invalid fixed fixture command",
    );
    expect(containerId("a".repeat(64))).toBe("a".repeat(64));
    const project = "nolia239-guard";
    expect(() =>
      docker(project, ["compose", "-p", "other", "-f", "compose.yml", "down"]),
    ).toThrow("Invalid fixture Compose project");
    expect(() =>
      docker(project, [
        "compose",
        "-p",
        project,
        "-f",
        "../compose.yml",
        "down",
      ]),
    ).toThrow("Invalid private fixture Compose file");
    expect(() => docker(project, ["volume", "rm", "real-volume"])).toThrow(
      "Invalid disposable resource",
    );
    expect(() => docker(project, ["build", "-t", "unrelated", "."])).toThrow(
      "Invalid candidate image build",
    );
    expect(["z", "a", "b"].sort(byName)).toEqual(["a", "b", "z"]);
  });
  it("derives private material from the fixture id, refuses caller paths and missing or malformed material", () => {
    const id = "nolia239-" + randomUUID().replaceAll("-", "").slice(0, 20);
    const dir = preparePrivateProjects(id),
      old = process.env.NOLIA_PROJECT_SECRETS;
    try {
      process.env.NOLIA_PROJECT_SECRETS = join(dir, "..", "outside");
      expect(() => requireFixtureDirectory(id)).toThrow();
      process.env.NOLIA_PROJECT_SECRETS = dir;
      expect(requireFixtureDirectory(id)).toBe(dir);
      expect(readSecret(id, "installation")).toMatch(/^[a-f\d-]{36}$/u);
      expect(readSecret(id, "org-id", true)).toBeNull();
      expect(() => readSecret(id, "../pg-admin")).toThrow(
        "Unknown fixture material",
      );
      expect(() => readSecret(id, "org-id")).toThrow();
      writeFileSync(join(dir, "org-id"), "invalid", {
        mode: 0o400,
        flag: "wx",
      });
      expect(() => readSecret(id, "org-id")).toThrow(
        "Invalid fixture material",
      );
      expect(() => preparePrivateProjects(id)).toThrow();
    } finally {
      rmSync(requireFixtureDirectory(id), { recursive: true });
      if (old === undefined) {
        delete process.env.NOLIA_PROJECT_SECRETS;
      } else {
        process.env.NOLIA_PROJECT_SECRETS = old;
      }
    }
  });
});
describe("packaged Worker health witness", () => {
  const loops = {
    audit: { lastCompletedAt: 1, consecutiveFailures: 0 },
    outbox: { lastCompletedAt: 2, consecutiveFailures: 0 },
    notifications: { lastCompletedAt: 3, consecutiveFailures: 0 },
  };
  const expected = ["audit", "notifications", "outbox"];
  const log = (l, progress = true) =>
    [
      "noise",
      JSON.stringify({ event: "worker.heartbeat", loops: l }),
      ...(progress ? [JSON.stringify({ event: "worker.progress" })] : []),
    ].join("\n");
  it("requires the exact healthy configured set plus progress", () => {
    expect(readyWorkerLogs(log(loops), expected)).toBe(true);
    expect(readyWorkerLogs(log(loops, false), expected)).toBe(false);
    expect(
      readyWorkerLogs(log({ ...loops, projects: loops.outbox }), expected),
    ).toBe(false);
    expect(
      readyWorkerLogs(
        log({
          ...loops,
          outbox: { lastCompletedAt: 0, consecutiveFailures: 0 },
        }),
        expected,
      ),
    ).toBe(false);
    expect(
      readyWorkerLogs(
        log({
          ...loops,
          outbox: { lastCompletedAt: 1, consecutiveFailures: 1 },
        }),
        expected,
      ),
    ).toBe(false);
  });
});
