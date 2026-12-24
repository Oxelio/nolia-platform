import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Outcome } from "./ci-artifact-reader.ts";

const pauses = [1000, 2000, 4000] as const;
const limit = 60_000;
export interface ReadbackClock {
  now(): number;
  timeout(milliseconds: number): AbortSignal;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
}
const systemClock: ReadbackClock = {
  now: () => performance.now(),
  timeout: (milliseconds) => AbortSignal.timeout(milliseconds),
  sleep: (milliseconds, signal) => delay(milliseconds, undefined, { signal }),
};
export interface ReadbackOptions {
  reference: string;
  output: string;
  read: (directory: string, signal: AbortSignal) => Promise<Outcome>;
  log: (reason: string) => void;
  clock?: ReadbackClock;
  signal?: AbortSignal;
}
async function checkContents(
  directory: string,
  reference: string,
  signal: AbortSignal,
) {
  const entries = await readdir(directory, { withFileTypes: true });
  if (
    entries.length !== 1 ||
    entries[0]?.name !== "lcov.info" ||
    !entries[0].isFile()
  ) {
    throw new Error("Expected one regular lcov.info");
  }
  const [expected, actual] = await Promise.all([
    readFile(reference, { signal }),
    readFile(join(directory, "lcov.info"), { signal }),
  ]);
  if (!expected.length || !expected.equals(actual)) {
    throw new Error("Coverage bytes differ");
  }
}
async function tryRead(
  options: ReadbackOptions,
  signal: AbortSignal,
  ensureTime: () => void,
): Promise<Outcome> {
  const dir = await mkdtemp(join(dirname(options.output), ".lcov-readback-"));
  try {
    ensureTime();
    const result = await options.read(dir, signal);
    ensureTime();
    if (result === "downloaded") {
      await checkContents(dir, options.reference, signal);
      ensureTime();
      await rename(dir, options.output);
      try {
        ensureTime();
      } catch (error) {
        await rm(options.output, { recursive: true, force: true });
        throw error;
      }
    }
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function verifyReadback(options: ReadbackOptions): Promise<void> {
  // A pre-existing result is never evidence for this attempt.
  const existing = await lstat(options.output).catch(
    (e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") {
        throw e;
      }
      return null;
    },
  );
  if (existing) {
    throw new Error("Readback output already exists");
  }
  const clock = options.clock ?? systemClock;
  const deadline = clock.now() + limit;
  const deadlineSignal = clock.timeout(limit);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadlineSignal])
    : deadlineSignal;
  const ensureTime = () => {
    if (deadlineSignal.aborted || clock.now() >= deadline) {
      throw new Error("Readback deadline exceeded");
    }
    signal.throwIfAborted();
  };
  for (let at = 0; at <= pauses.length; at++) {
    ensureTime();
    options.log(`Coverage readback attempt ${at + 1}/4`);
    const outcome = await tryRead(options, signal, ensureTime);
    options.log(`Coverage readback: ${outcome}`);
    if (outcome === "downloaded") {
      return;
    }
    if (outcome !== "inventory-absent" && outcome !== "download-absent") {
      throw new Error("Unclassified readback outcome");
    }
    const pause = pauses[at];
    if (pause === undefined) {
      throw new Error("Expected uploaded ID still absent after four attempts");
    }
    if (clock.now() + pause >= deadline) {
      throw new Error("Readback deadline exceeded");
    }
    await clock.sleep(pause, signal);
  }
}
