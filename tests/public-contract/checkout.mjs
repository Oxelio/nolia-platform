import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Witness, check } from "./wire.mjs";

export const folder = "tests/public-contract";
export const files = [
  "run.mjs",
  "checkout.mjs",
  "wire.mjs",
  "nolia-public-contract-wire.d.mts",
  "matrix.mjs",
  "producer.driver.ts",
  "consumer.driver.tsx",
];
export const root = fileURLToPath(new URL("../../", import.meta.url));
export const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  LANG: "C",
  CI: "1",
  HUSKY: "0",
  NOLIA_MANAGED_ENV: "1",
  GIT_TERMINAL_PROMPT: "0",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
};
export function git(cwd, ...args) {
  try {
    return execFileSync("git", args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 2 ** 24,
    });
  } catch {
    throw new Witness("git.object");
  }
}
export function identify(revision) {
  check(
    /^[0-9a-f]{40}$/u.test(revision) &&
      git(root, "rev-parse", "--verify", revision + "^{commit}")
        .toString()
        .trim() === revision,
    "git.revision",
  );
}
export function frozen(verifier) {
  return Object.fromEntries(
    files.map((file) => {
      const bytes = git(root, "show", verifier + ":" + folder + "/" + file);
      check(
        bytes.equals(readFileSync(path.join(root, folder, file))),
        "verifier.changed",
      );
      return [file, sha256(bytes)];
    }),
  );
}
const groups = new Set();
let stopping = false;
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}
export function interrupt() {
  stopping = true;
  for (const pid of groups) signalGroup(pid, "SIGTERM");
}
export async function execute(
  cwd,
  command,
  args,
  { capture = false, packet, timeout = 300000 } = {},
) {
  check(!stopping, "execution.interrupted");
  return await new Promise((resolve, reject) => {
    let chunks = [],
      size = 0,
      timedOut = false;
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: [
        "ignore",
        capture ? "pipe" : "ignore",
        "ignore",
        ...(packet === undefined ? [] : ["pipe", "pipe"]),
      ],
      detached: true,
    });
    const replies = [];
    let replySize = 0;
    if (packet !== undefined) {
      child.stdio[3].on("error", () => undefined); // A runner that never imported its driver is not evaluated.
      child.stdio[3].end(JSON.stringify(packet));
      child.stdio[4].on("data", (part) => {
        replySize += part.length;
        if (replySize <= 128 * 1024) replies.push(part);
      });
    }
    const pid = child.pid;
    if (pid) groups.add(pid);
    const timeoutId = setTimeout(() => {
      timedOut = true;
      if (pid) signalGroup(pid, "SIGTERM");
    }, timeout);
    const killId = setInterval(() => {
      if (pid && (timedOut || stopping)) signalGroup(pid, "SIGKILL");
    }, 1000);
    child.stdout?.on("data", (chunk) => {
      size += chunk.length;
      if (size <= 8 * 1024 * 1024) chunks.push(chunk);
    });
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    child.once("close", async (code) => {
      clearTimeout(timeoutId);
      clearInterval(killId);
      try {
        if (pid && signalGroup(pid, 0)) {
          signalGroup(pid, "SIGTERM");
          for (let i = 0; i < 20 && signalGroup(pid, 0); i++)
            await new Promise((r) => setTimeout(r, 25));
          if (signalGroup(pid, 0)) signalGroup(pid, "SIGKILL");
          for (let i = 0; i < 20 && signalGroup(pid, 0); i++)
            await new Promise((r) => setTimeout(r, 25));
          check(!signalGroup(pid, 0), "cleanup.process-group");
        }
        check(!stopping, "execution.interrupted");
        check(
          !failed && !timedOut && size <= 8 * 1024 * 1024,
          "execution.prerequisite",
        );
        check(replySize <= 128 * 1024, "ipc.size");
        let reply;
        if (replies.length) {
          try {
            reply = JSON.parse(Buffer.concat(replies).toString("utf8"));
          } catch {
            throw new Witness("ipc.packet");
          }
        }
        resolve({
          code,
          reply,
          output: capture ? Buffer.concat(chunks).toString("utf8") : "",
        });
      } catch (error) {
        reject(error);
      } finally {
        if (pid) groups.delete(pid);
        chunks = [];
      }
    });
  });
}
export async function timed(command) {
  const started = performance.now();
  const result = await command();
  return { result, ms: Math.round(performance.now() - started) };
}
export async function required(cwd, command, args, stage, options) {
  const { code, output } = await execute(cwd, command, args, options);
  check(code === 0, stage);
  return output;
}
export async function setup(area, side, revision, verifier) {
  const dir = path.join(area, side);
  const checkout = await timed(async () => {
    // Separate object/index/work trees. Never copy a lockfile, app or build from the other side.
    await required(
      root,
      "git",
      ["clone", "--shared", "--no-checkout", "--quiet", "--", root, dir],
      "git.clone",
    );
    await required(
      dir,
      "git",
      [
        "-c",
        "advice.detachedHead=false",
        "checkout",
        "--detach",
        "--quiet",
        revision,
      ],
      "git.checkout",
    );
    check(
      git(dir, "rev-parse", "HEAD").toString().trim() === revision &&
        git(dir, "status", "--porcelain").length === 0,
      "git.dirty",
    );
  });
  const expected = JSON.parse(
    readFileSync(path.join(dir, "package.json"), "utf8"),
  ).packageManager;
  const pnpm = (
    await required(dir, "pnpm", ["--version"], "tool.pnpm", { capture: true })
  ).trim();
  check("pnpm@" + pnpm === expected, "tool.pnpm-version");
  const lock = git(dir, "rev-parse", "HEAD:pnpm-lock.yaml").toString().trim();
  const before = sha256(readFileSync(path.join(dir, "pnpm-lock.yaml")));
  const install = await timed(() =>
    required(
      dir,
      "pnpm",
      ["install", "--frozen-lockfile"],
      "setup.frozen-install",
      { timeout: 900000 },
    ),
  );
  const build = await timed(() =>
    required(
      dir,
      "pnpm",
      [
        "-r",
        "--filter",
        "./packages/**",
        "--workspace-concurrency=2",
        "--if-present",
        "run",
        "build",
      ],
      "setup.workspace-exports",
      { timeout: 600000 },
    ),
  );
  check(
    sha256(readFileSync(path.join(dir, "pnpm-lock.yaml"))) === before &&
      git(dir, "diff", "--name-only", "HEAD").length === 0,
    "git.dirty",
  );
  const versions = {};
  for (const [app, source, target] of [
    ["api", "producer.driver.ts", "src/nolia-public-contract-opt-in.spec.ts"],
    [
      "web",
      "consumer.driver.tsx",
      "src/pages/nolia-public-contract-opt-in.spec.tsx",
    ],
  ]) {
    const home = path.join(dir, "apps", app),
      stage = path.join(home, path.dirname(target));
    for (const [src, dest] of [
      [source, path.basename(target)],
      ["wire.mjs", "nolia-public-contract-wire.mjs"],
      ["nolia-public-contract-wire.d.mts", "nolia-public-contract-wire.d.mts"],
    ]) {
      const bytes = git(root, "show", verifier + ":" + folder + "/" + src);
      writeFileSync(path.join(stage, dest), bytes, { flag: "wx", mode: 0o600 });
      check(
        sha256(readFileSync(path.join(stage, dest))) === sha256(bytes),
        "verifier.staged",
      );
    }
    const manifest = realpathSync(
      path.join(home, "node_modules/vitest/package.json"),
    );
    check(
      manifest.startsWith(realpathSync(dir) + path.sep),
      "tool.vitest-location",
    );
    versions[app] = JSON.parse(readFileSync(manifest, "utf8")).version;
  }
  return {
    dir,
    info: {
      revision,
      lock,
      lockSha256: before,
      pnpm,
      vitest: versions,
      checkoutMs: checkout.ms,
      installMs: install.ms,
      buildMs: build.ms,
    },
  };
}
export function vitest(home) {
  return path.join(home, "node_modules/vitest/vitest.mjs");
}
const focused = {
  api: [
    "src/features/iam/sign-up/sign-up.controller.spec.ts",
    "src/features/iam/sign-up/sign-up.presenter.spec.ts",
    "src/notifications/notification.routes.spec.ts",
  ],
  web: [
    "src/services/api.spec.ts",
    "src/pages/SignUpPage.spec.tsx",
    "src/pages/localized-error-feedback.spec.tsx",
  ],
};
export async function focus(dir) {
  const results = {};
  for (const [app, files] of Object.entries(focused)) {
    const home = path.join(dir, "apps", app);
    check(
      files.every((file) => existsSync(path.join(home, file))),
      "focus.missing",
    );
    const { result, ms } = await timed(() =>
      execute(
        home,
        process.execPath,
        [
          vitest(home),
          "run",
          "--maxWorkers=1",
          "--reporter=json",
          "--silent=true",
          ...files,
        ],
        { capture: true },
      ),
    );
    let report;
    try {
      report = JSON.parse(result.output);
    } catch {
      throw new Witness("focus.report");
    }
    check(
      report.testResults?.length === files.length &&
        Number.isSafeInteger(report.numTotalTests) &&
        report.numTotalTests > 0,
      "focus.tests",
    );
    results[app] = {
      passed:
        result.code === 0 &&
        report.success === true &&
        report.numPassedTests === report.numTotalTests,
      tests: report.numTotalTests,
      ms,
    };
  }
  return results;
}
