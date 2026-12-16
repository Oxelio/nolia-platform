import { spawn } from "node:child_process";
import { join } from "node:path";

import { check } from "./isolation.ts";

const script = join(import.meta.dirname, "supervisor.py");

export interface Profile {
  drained: boolean;
}

export async function supervised(
  command: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
  signal: AbortSignal,
  profile: Profile,
) {
  signal.throwIfAborted();
  const preflight = command.length === 0;
  return new Promise<number>((resolve, reject) => {
    const child = spawn(
      "python3",
      ["-I", "-B", script, String(timeout / 1000), ...command],
      {
        cwd: import.meta.dirname,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    let receipt = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => {
      receipt += data;
    });
    if (!preflight) {
      profile.drained = false;
    }
    const fail = () => reject(new Error("Fixture supervisor failed"));
    const overdue = () => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.unref();
      fail();
    };
    let watchdog = setTimeout(overdue, timeout + 8000);
    const stop = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(overdue, 8000);
      child.kill("SIGTERM");
    };
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", fail);
    child.once("close", (status) => {
      signal.removeEventListener("abort", stop);
      clearTimeout(watchdog);
      if (receipt !== "drained\n" || status === null) {
        fail();
        return;
      }
      profile.drained = true;
      if (signal.aborted) {
        fail();
      } else {
        resolve(status);
      }
    });
  });
}

export async function requireSupervisor(signal: AbortSignal) {
  check(
    (await supervised([], { PATH: process.env.PATH }, 5000, signal, {
      drained: true,
    })) === 0,
  );
}
