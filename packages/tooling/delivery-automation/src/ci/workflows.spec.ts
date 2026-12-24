import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, string | boolean | number>;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
}
interface Job {
  uses?: string;
  needs?: string | string[];
  if?: string;
  secrets?: unknown;
  permissions?: Record<string, string>;
  with?: Record<string, string>;
  "continue-on-error"?: boolean;
  steps?: Step[];
}
interface Workflow {
  concurrency: { group: string; "cancel-in-progress": string };
  on: Record<
    string,
    { branches?: string[]; types?: string[]; secrets?: unknown }
  >;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

function workflow(name: string): Workflow {
  return parse(
    readFileSync(
      new URL(`../../../../../.github/workflows/${name}.yml`, import.meta.url),
      "utf8",
    ),
  ) as Workflow;
}

describe("CI trust and failure boundaries", () => {
  const ci = workflow("delivery-automation-validation");
  const shared = workflow("repository-validation");
  const release = workflow("release");

  it("contains only CI, shared validation, and source release workflows", () => {
    const workflows = readdirSync(
      new URL("../../../../../.github/workflows/", import.meta.url),
    ).filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"));
    expect(workflows.sort()).toEqual([
      "delivery-automation-validation.yml",
      "release.yml",
      "repository-validation.yml",
    ]);
  });

  describe("early style diagnostics in the primary job", () => {
    const build = { name: "Build", run: "pnpm build" };
    const lint = { name: "Lint", run: "pnpm lint" };
    const format = { name: "Check formatting", run: "pnpm format:check" };
    const nextStep = {
      name: "Preview release version without publishing",
    };
    const sequence = [build, lint, format, nextStep];

    function expectEarlyStyleChecks(steps: readonly Step[]): void {
      const start = steps.findIndex(
        (step) => step.name === build.name && step.run === build.run,
      );
      expect(start).toBeGreaterThanOrEqual(0);
      expect(steps.slice(start + 1, start + 3)).toStrictEqual([lint, format]);
      expect(steps[start + 3]?.name).toBe(nextStep.name);
      for (const check of [lint, format]) {
        expect(
          steps.filter(
            (step) => step.name === check.name || step.run === check.run,
          ),
        ).toHaveLength(1);
      }
    }

    it("runs each unchanged check once, immediately after Build", () => {
      expectEarlyStyleChecks(shared.jobs["validate"]?.steps ?? []);
    });

    it.each<[string, Step[]]>([
      ["reversed checks", [build, format, lint, nextStep]],
      [
        "an intervening step",
        [build, lint, { name: "Other" }, format, nextStep],
      ],
      ["missing lint", [build, format, nextStep]],
      ["missing formatting", [build, lint, nextStep]],
      ["a repeated command", [...sequence, { name: "Other", run: lint.run }]],
      [
        "a repeated name",
        [...sequence, { name: format.name, run: "echo other" }],
      ],
      [
        "an altered command",
        [build, { ...lint, run: "pnpm lint --quiet" }, format, nextStep],
      ],
      [
        "a tolerated failure",
        [build, lint, { ...format, "continue-on-error": true }, nextStep],
      ],
      [
        "conditional execution",
        [build, { ...lint, if: "always()" }, format, nextStep],
      ],
    ])("rejects %s", (_fault, steps) => {
      expect(() => expectEarlyStyleChecks(steps)).toThrow();
    });
  });

  it("imports the validated type context without installing or building in the credential-bearing job", () => {
    const primary = shared.jobs["validate"]?.steps ?? [];
    const exported = primary.find(
      (step) =>
        step.with?.["name"] === "sonar-type-context-${{ github.run_attempt }}",
    );
    expect(exported?.with?.["path"]).toBe(
      "${{ runner.temp }}/sonar-type-context.tar.gz",
    );
    const packageContext = primary.find((step) =>
      step.run?.includes("find node_modules apps packages"),
    );
    expect(packageContext?.run).toContain("-prune -print0");
    expect(packageContext?.run).toContain("--null --files-from=-");
    const analysis = ci.jobs["sonar"]?.steps ?? [];
    const imported = analysis.findIndex(
      (step) =>
        step.with?.["artifact-ids"] === "${{ needs.validate.outputs.type_id }}",
    );
    const restored = analysis.findIndex((step) =>
      step.run?.includes("tar --extract"),
    );
    const scanned = analysis.findIndex((step) =>
      step.uses?.startsWith("SonarSource/sonarqube-scan-action@"),
    );
    expect(imported).toBeGreaterThanOrEqual(0);
    expect(restored).toBeGreaterThan(imported);
    expect(scanned).toBeGreaterThan(restored);
    for (const step of analysis.slice(imported, scanned)) {
      expect(step.env?.["SONAR_TOKEN"]).toBeUndefined();
      expect(step.run ?? "").not.toMatch(/pnpm (?:install|build)/u);
    }
  });

  it("validates draft, edited and integrated candidates through the same read-only workflow", () => {
    expect(ci.on["pull_request"]?.branches).toEqual(["main"]);
    expect(ci.on["pull_request"]?.types).toContain("edited");
    expect(ci.on["push"]?.branches).toEqual(["main"]);
    for (const definition of [ci, shared]) {
      expect(definition.on).not.toHaveProperty("pull_request_target");
      expect(definition.on).not.toHaveProperty("workflow_run");
      expect(definition.permissions).toEqual({ contents: "read" });
      for (const [name, job] of Object.entries(definition.jobs)) {
        expect(job.permissions ?? definition.permissions).toEqual({
          contents: "read",
          ...(definition === ci && name === "quality"
            ? { actions: "read", checks: "read", "pull-requests": "read" }
            : {}),
        });
      }
    }
    for (const caller of [ci.jobs["validate"], release.jobs["validate"]]) {
      expect(caller?.uses).toBe(
        "./.github/workflows/repository-validation.yml",
      );
      expect(caller?.secrets).toBeUndefined();
    }
    expect(shared.on["workflow_call"]?.secrets).toBeUndefined();
    expect(JSON.stringify(shared)).not.toContain("secrets.");
    for (const job of Object.values(shared.jobs)) {
      expect(
        job.steps?.find((step) => step.uses?.startsWith("actions/checkout@"))
          ?.with?.["ref"],
      ).toBe("${{ inputs.candidate_sha }}");
    }
    expect(release.jobs["validate"]?.with?.["candidate_sha"]).toBe(
      "${{ needs.plan.outputs.source_sha }}",
    );
  });

  it("allows errors only at the two informational jobs, never at a step", () => {
    for (const definition of [ci, shared, release]) {
      const allowed = definition === ci ? ["browser-e2e", "sonar"] : [];
      expect(
        Object.entries(definition.jobs)
          .filter(([, job]) => job["continue-on-error"] !== undefined)
          .map(([name]) => name)
          .sort(),
      ).toEqual(allowed);
      for (const name of allowed) {
        expect(definition.jobs[name]?.["continue-on-error"]).toBe(true);
      }
      for (const job of Object.values(definition.jobs)) {
        for (const step of job.steps ?? []) {
          expect(step["continue-on-error"]).toBeUndefined();
        }
        expect([job.needs].flat()).not.toContain("sonar");
        expect([job.needs].flat()).not.toContain("browser-e2e");
      }
    }
    expect(ci.jobs["quality"]?.needs).toEqual([
      "route",
      "validate",
      "dependency-review",
    ]);
    expect(ci.jobs["quality"]?.if).toBe("always()");
    expect(release.jobs["generate"]?.needs).toEqual(["plan", "validate"]);
    expect(release.jobs["publish"]?.needs).toEqual([
      "plan",
      "validate",
      "generate",
    ]);
    expect(ci.jobs["sonar"]?.steps?.at(-1)?.if).toBe("always()");
  });

  it("never enters the credential-bearing Sonar job for a fork, Dependabot or a non-main dispatch", () => {
    for (const [event, ref, repo, author, allowed] of [
      [
        "pull_request",
        "refs/pull/63/merge",
        "Oxelio/architecture-web",
        "Oxelio",
        true,
      ],
      [
        "pull_request",
        "refs/pull/63/merge",
        "contributor/fork",
        "contributor",
        false,
      ],
      [
        "pull_request",
        "refs/pull/63/merge",
        "Oxelio/architecture-web",
        "dependabot[bot]",
        false,
      ],
      ["push", "refs/heads/main", "Oxelio/architecture-web", "Oxelio", true],
      [
        "workflow_dispatch",
        "refs/heads/temporary",
        "Oxelio/architecture-web",
        "Oxelio",
        false,
      ],
    ]) {
      const github = {
        event_name: event,
        ref,
        repository: "Oxelio/architecture-web",
        event: {
          pull_request: {
            head: { repo: { full_name: repo } },
            user: { login: author },
          },
        },
      };
      expect(
        runInNewContext(
          ci.jobs["sonar"]?.if ?? "false",
          { github, needs: { route: { outputs: { mode: "full" } } } },
          { timeout: 100 },
        ),
      ).toBe(allowed);
    }
    expect(
      ci.jobs["sonar"]?.steps?.some((step) =>
        step.run?.includes("pnpm install"),
      ),
    ).toBe(false);
    for (const [name, job] of Object.entries(ci.jobs)) {
      if (name !== "sonar") {
        expect(JSON.stringify(job)).not.toContain("secrets.");
      }
    }
  });

  it("isolates browser evidence from Quality checks, Sonar and release", () => {
    const id = "browser-e2e";
    const pilot = ci.jobs[id];
    expect(pilot?.needs).toBe("route");
    expect(pilot?.if).toBe("needs.route.outputs.mode == 'full'");
    expect(pilot?.permissions).toEqual({ contents: "read" });
    expect(pilot?.secrets).toBeUndefined();
    expect(JSON.stringify(pilot)).not.toContain("secrets.");
    expect(pilot?.steps?.[0]?.with).toEqual({
      ref: "${{ github.sha }}",
      "persist-credentials": false,
    });
    expect(pilot?.steps?.[1]?.run).toContain(
      'test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"',
    );
    expect(
      pilot?.steps?.some(
        (step) => step.run === "pnpm install --frozen-lockfile",
      ),
    ).toBe(true);
    const journeys = pilot?.steps?.find((step) => step.id === "journeys");
    expect(journeys?.run).toContain("set -euo pipefail");
    expect(journeys?.run).toContain(
      'node tests/e2e/run.ts headless 2>&1 | tee -a "$GITHUB_STEP_SUMMARY"',
    );
    expect(journeys?.env).toEqual({ CI: "true" });
    const outcome = pilot?.steps?.at(-1);
    expect(outcome?.if).toBe("always()");
    expect(outcome?.env).toEqual({
      JOURNEYS_OUTCOME: "${{ steps.journeys.outcome }}",
    });
    expect(
      pilot?.steps?.some((step) => step.uses?.includes("upload-artifact")),
    ).toBe(false);
    expect(shared.jobs).not.toHaveProperty(id);
    expect(release.jobs).not.toHaveProperty(id);
  });

  it("expands the browser preflight probe to the running Bash process", () => {
    const preflight = ci.jobs["browser-e2e"]?.steps?.[1]?.run;
    const probe = preflight
      ?.split("\n")
      .find((line) => line.includes("/proc/"));
    expect(probe).toBe('test -r "/proc/${BASHPID}/task/${BASHPID}/children"');
    if (process.platform !== "linux") {
      return;
    }
    const result = spawnSync(
      "bash",
      [
        "-c",
        [
          "set -eu",
          'test() { [[ "$#" == 2 && "$1" == -r && "$2" == "/proc/${BASHPID}/task/${BASHPID}/children" ]]; }',
          probe,
        ].join("\n"),
      ],
      { encoding: "utf8" },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
  });

  it("collects workspace and tooling coverage before exporting the merged artifact", () => {
    const primary = shared.jobs["validate"],
      runtime = shared.jobs["runtime-installation"],
      compatibility = shared.jobs["node-compatibility"],
      coverage = shared.jobs["coverage"],
      complete = shared.jobs["validation-complete"];
    for (const lane of [primary, runtime, compatibility]) {
      expect(lane).toBeDefined();
      expect(lane?.needs).toBeUndefined();
    }
    expect(coverage?.needs).toEqual(["validate", "runtime-installation"]);
    expect(complete?.needs).toEqual([
      "validate",
      "runtime-installation",
      "node-compatibility",
      "coverage",
    ]);
    expect(complete?.if).toBe("always()");
    expect(
      primary?.steps?.some((step) =>
        step.run?.includes('ci-validation.ts" workspace'),
      ),
    ).toBe(true);
    expect(
      primary?.steps?.some((step) => step.run?.includes("docker build")),
    ).toBe(false);
    expect(
      runtime?.steps?.some((step) => step.run?.includes("docker build")),
    ).toBe(true);
    expect(
      runtime?.steps?.find((step) => step.run === "pnpm ci:test:tooling")
        ?.env?.["RUN_INSTALLATION_REHEARSAL"],
    ).toBe("1");
    expect(
      compatibility?.steps?.some((step) => step.run === "pnpm ci:test:tooling"),
    ).toBe(true);
    expect(
      coverage?.steps
        ?.filter((step) => step.uses?.includes("download-artifact"))
        .every(
          (step) =>
            step.with?.["artifact-ids"] &&
            step.with?.["digest-mismatch"] === "error",
        ),
    ).toBe(true);
    expect(
      coverage?.steps?.some((step) =>
        step.run?.includes("cmp coverage/lcov.info"),
      ),
    ).toBe(true);
    const root = JSON.parse(
      readFileSync(
        new URL("../../../../../package.json", import.meta.url),
        "utf8",
      ),
    ) as { scripts: Record<string, string> };
    const command = root.scripts["ci:test:tooling"];
    expect(command).toContain("--experimental-test-coverage");
    expect(command).toContain("--test-coverage-include=scripts/*.ts");
    expect(command).toContain("--test-coverage-exclude=scripts/*.test.ts");
    expect(command).not.toContain(".mjs");
    expect(command).toContain("--test-reporter=lcov");
    expect(command).toContain(
      "--test-reporter-destination=coverage/scripts/lcov.info",
    );
    expect(command).toContain("scripts/run-workspace-tests.test.ts");
    expect(command).toContain("scripts/merge-coverage.test.ts");
    expect(command).toContain("scripts/quality-gate.test.ts");
    expect(command).toContain("scripts/check-markdown-links.test.ts");
    expect(command).toContain("scripts/run-o2-mailpit-test.test.ts");
    expect(root.scripts["typecheck"]).toContain("pnpm typecheck:scripts");
  });

  it("uses the control revision's locked, exact-ID reader after upload and before comparison and stamping", () => {
    const coverage = shared.jobs["coverage"];
    const steps = coverage?.steps ?? [];
    const stage = steps.findIndex((step) =>
      step.name?.startsWith("Prepare the locked LCOV reader"),
    );
    const control = steps.findIndex((step) =>
      step.run?.includes('git archive "$GITHUB_WORKFLOW_SHA" scripts'),
    );
    expect(control).toBeGreaterThanOrEqual(0);
    expect(stage).toBeGreaterThan(control);
    const install = steps[stage]?.run ?? "";
    expect(install).toContain('control="$RUNNER_TEMP/nolia-control/scripts"');
    expect(install).toContain('mkdir "$action_root"');
    expect(install).toContain(
      'cd "$control/coverage-artifact-action" && npm ci --ignore-scripts',
    );
    expect(install).toContain(
      'cp -R "$control/coverage-artifact-action/." "$action_root/"',
    );
    expect(install).toContain(
      '"$control/ci-artifact-reader.ts" "$control/ci-artifact-readback.ts" "$control/ci-run-stamp.ts"',
    );
    expect(install).toContain(
      'cp "$control/ci-artifact-action.ts" "$control/ci-artifact-action-worker.ts" "$action_root/"',
    );
    const upload = steps.findIndex((step) => step.id === "lcov");
    const verify = steps.findIndex(
      (step) => step.uses === "./.nolia-lcov-readback",
    );
    const compare = steps.findIndex((step) =>
      step.run?.includes("cmp coverage/lcov.info"),
    );
    expect(upload).toBeGreaterThan(stage);
    expect(verify).toBeGreaterThan(upload);
    expect(steps[verify]?.env).toEqual({
      LCOV_ID: "${{ steps.lcov.outputs.artifact-id }}",
      LCOV_DIGEST: "${{ steps.lcov.outputs.artifact-digest }}",
    });
    expect(steps[verify]?.with).toBeUndefined();
    expect(compare).toBeGreaterThan(verify);
    expect(steps.findIndex((step) => step.id === "completed")).toBeGreaterThan(
      compare,
    );
    expect(
      steps
        .slice(0, upload)
        .filter((step) => step.uses?.includes("actions/download-artifact")),
    ).toHaveLength(2);
    expect(coverage?.permissions).toBeUndefined();
    const resource = (file: string) =>
      readFileSync(
        new URL(
          "../../../../../scripts/coverage-artifact-action/" + file,
          import.meta.url,
        ),
        "utf8",
      );
    expect(parse(resource("action.yml")).runs).toEqual({
      using: "node24",
      main: "ci-artifact-action.ts",
    });
    expect(JSON.parse(resource("package.json")).dependencies).toEqual({
      "@actions/artifact": "6.3.1",
    });
    expect(
      JSON.parse(resource("package-lock.json")).packages[
        "node_modules/@actions/artifact"
      ].version,
    ).toBe("6.3.1");
  });

  it("runs metadata routing without expensive validation and isolates cancellation groups", () => {
    expect(
      ci.jobs["route"]?.steps?.find((step) => step.id === "route")?.run,
    ).toContain("node scripts/quality-gate.ts route");
    expect(ci.jobs["route"]?.steps?.at(-1)?.name).toBe(
      "Selected validation route (${{ steps.route.outputs.mode }})",
    );
    expect(ci.jobs["route"]?.steps?.at(-1)?.run).toBe(":");
    expect(ci.jobs["validate"]?.if).toBe("needs.route.outputs.mode == 'full'");
    expect(ci.jobs["dependency-review"]?.if).toContain(
      "needs.route.outputs.mode == 'full'",
    );
    expect(ci.jobs["sonar"]?.if).toContain(
      "needs.route.outputs.mode == 'full'",
    );
    expect(ci.concurrency.group).toContain(
      "github.event.action == 'edited' && github.run_id",
    );
    expect(ci.jobs).not.toHaveProperty("commitlint");
    const quality = ci.jobs["quality"]?.steps ?? [];
    expect(
      quality.some(
        (step) =>
          step.run === "pnpm install --frozen-lockfile --ignore-scripts",
      ),
    ).toBe(true);
    const gate = quality.at(-1);
    expect(gate?.run).toBe("node scripts/quality-gate.ts");
    expect(gate?.env?.["GITHUB_TOKEN"]).toBe("${{ github.token }}");
    expect(gate?.env?.["VALIDATION_MODE"]).toBe(
      "${{ needs.route.outputs.mode }}",
    );
    expect(JSON.stringify(quality)).not.toContain(
      "github.event.pull_request.title",
    );
  });

  it("records actual PR inputs before candidate installation in both supported runtimes", () => {
    for (const [name, role] of [
      ["validate", "primary"],
      ["node-compatibility", "node24"],
      ["runtime-installation", "runtime"],
    ] as const) {
      const steps = shared.jobs[name]?.steps ?? [];
      const setup = steps.findIndex((step) =>
        step.uses?.startsWith("actions/setup-node@"),
      );
      const identity = steps.findIndex((step) =>
        step.run?.includes('ci-validation.ts" identity'),
      );
      expect(setup).toBeGreaterThanOrEqual(0);
      expect(identity).toBeGreaterThan(setup);
      expect(steps[setup]?.with?.["package-manager-cache"]).toBe(false);
      const upload = steps.findIndex(
        (step) =>
          step.with?.["name"] ===
          `pr-validation-identity-\${{ github.run_attempt }}-${role}`,
      );
      const install = steps.findIndex(
        (step) => step.run === "pnpm install --frozen-lockfile",
      );
      expect(identity).toBeGreaterThanOrEqual(0);
      expect(upload).toBeGreaterThan(identity);
      expect(install).toBeGreaterThan(upload);
      expect(steps[identity]?.if).toBeUndefined();
      const common = shared as Workflow & { env: Record<string, string> };
      expect(common.env["CANDIDATE_SHA"]).toBe("${{ inputs.candidate_sha }}");
      expect(common.env["COMPARISON_BASE"]).toBe(
        "${{ inputs.comparison_base }}",
      );
      expect(steps[identity]?.env?.["VALIDATION_JOB"]).toBe(role);
      expect(steps[upload]?.if).toBeUndefined();
      expect(steps[upload]?.with?.["retention-days"]).toBe(7);
      expect(steps[upload]?.with?.["if-no-files-found"]).toBe("error");
      expect(steps.some((step) => step.run === "pnpm ci:test:tooling")).toBe(
        role !== "primary",
      );
    }
  });

  it("keeps source execution and publication credentials separate", () => {
    const steps = shared.jobs["validate"]?.steps ?? [];
    expect(
      steps.some((step) => step.run?.includes('ci-validation.ts" workspace')),
    ).toBe(true);
    expect(
      steps.some((step) => step.run?.startsWith("git diff --check ")),
    ).toBe(true);
    expect(release.jobs["publish"]?.permissions).toEqual({
      contents: "write",
      actions: "read",
    });
    expect(
      release.jobs["publish"]?.steps?.find((step) =>
        step.uses?.startsWith("actions/checkout@"),
      )?.with?.["ref"],
    ).toBe("${{ github.workflow_sha }}");
    expect(
      release.jobs["publish"]?.steps?.some(
        (step) =>
          step.run === "pnpm install --frozen-lockfile --ignore-scripts",
      ),
    ).toBe(true);
    expect(
      release.jobs["generate"]?.steps?.some(
        (step) => step.run === "pnpm build",
      ),
    ).toBe(false);
  });
});
