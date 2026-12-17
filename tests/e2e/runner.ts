import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isCheckpoint } from "./checkpoints.ts";
import type { Fixture } from "./fixture.ts";
import { supervised } from "./supervisor.ts";

const cli = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
const directory = import.meta.dirname;
export const modes = ["headless", "headed", "ui", "codegen", "matrix"] as const;
export type Mode = (typeof modes)[number];

export function argumentsFor(mode: Mode, origin: string) {
  if (mode === "codegen") {
    return [join(directory, "browser.ts"), "codegen", origin];
  }
  const args = ["test", "--config=playwright.config.ts"];
  if (mode !== "matrix") {
    args.push("--project=chromium");
  }
  if (mode === "headed") {
    args.push("--headed");
  }
  if (mode === "ui") {
    args.push("--ui", "--ui-host=127.0.0.1");
  }
  return [cli, ...args];
}

const row =
  /^(?:chromium|firefox|webkit) E2E-(?:0[1-9]|1[0-5]) (?:passed|failed|skipped|missing|flaky|timedOut|interrupted) \d+ms retries=\d+$/u;
const totals =
  /^suite (?:passed|failed|timedout|interrupted) cases=\d+ missing=\d+ skipped=\d+ duration=\d+ms$/u;

function validLine(line: string) {
  if (row.test(line)) {
    return true;
  }
  const match = /^(?:chromium|firefox|webkit) checkpoint ([a-z-]+)$/u.exec(
    line,
  );
  return isCheckpoint(match?.[1]);
}

export function readSummary(path: string) {
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  const last = lines.pop();
  if (!last || !totals.test(last) || !lines.every(validLine)) {
    throw new Error("Invalid E2E summary");
  }
  return [...lines, last].join("\n") + "\n";
}

function browserEnvironment(fixture?: Fixture) {
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LOCALAPPDATA",
    "DISPLAY",
    "XAUTHORITY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "PLAYWRIGHT_BROWSERS_PATH",
    "CI",
  ]) {
    const value = process.env[name];
    if (value) {
      env[name] = value;
    }
  }
  if (fixture) {
    const ca = join(fixture.home, "ca.crt");
    Object.assign(env, {
      HOME: fixture.home,
      TMPDIR: fixture.home,
      PLAYWRIGHT_BROWSERS_PATH:
        process.env.PLAYWRIGHT_BROWSERS_PATH ??
        join(homedir(), ".cache/ms-playwright"),
      NODE_EXTRA_CA_CERTS: ca,
      SSL_CERT_FILE: ca,
      E2E_API_CONTAINER: fixture.api,
    });
  }
  return env;
}

export async function runSuite(
  mode: Mode | "fixture",
  suite: string,
  origin: string,
  fixture?: Fixture,
) {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.protocol !== "https:" ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    !url.port
  ) {
    throw new Error("Expected an isolated HTTPS loopback origin");
  }
  const dir = mkdtempSync(join(fixture?.home ?? tmpdir(), "nolia-e2e-"));
  try {
    const args = mode === "fixture" ? [] : argumentsFor(mode, origin);
    const interactive = mode === "ui" || mode === "codegen";
    const env = {
      ...browserEnvironment(fixture),
      E2E_PRIVATE_DIR: dir,
      E2E_SUITE: suite,
      E2E_ORIGIN: origin,
      E2E_MATRIX: mode === "matrix" ? "1" : "0",
    };
    const launch = (command: string[], timeout: number) => {
      if (fixture) {
        return supervised(
          [process.execPath, ...command],
          env,
          timeout,
          fixture.signal,
          fixture.profile,
        );
      }
      // Offline reporter tests have no fixture, browser or private trust.
      return new Promise<number | null>((resolve, reject) => {
        const child = spawn(process.execPath, command, {
          cwd: directory,
          stdio: "ignore",
          timeout,
          killSignal: "SIGKILL",
          env,
        });
        child.once("error", reject);
        child.once("close", resolve);
      });
    };
    if (
      fixture &&
      mode !== "codegen" &&
      (await launch([join(directory, "browser.ts")], 45_000)) !== 0
    ) {
      throw new Error("Browser trust failed");
    }
    if (mode === "fixture") {
      if (!fixture) {
        throw new Error("No fixture");
      }
      return {
        exitCode: 0,
        summary: "E2E fixture smoke passed (not journey evidence)\n",
      };
    }
    const code = await launch(args, 16 * 60_000);
    // Interactive tools are never acceptance evidence.
    if (interactive) {
      return {
        exitCode: code ?? 1,
        summary: "interactive session (not evidence)\n",
      };
    }
    const summary = readSummary(join(dir, "summary.txt"));
    return {
      exitCode: code === 0 && summary.includes("suite passed ") ? 0 : 1,
      summary,
    };
  } finally {
    if (!fixture || fixture.profile.drained) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
