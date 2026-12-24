import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { artifactRef, natural } from "./ci-run-stamp.ts";

export function uploadIdentity(id: unknown, digest: unknown, attempt: unknown) {
  if (
    typeof attempt !== "string" ||
    !/^[1-9]\d*$/u.test(attempt) ||
    !natural(Number(attempt))
  ) {
    throw new Error("Invalid coverage upload attempt");
  }
  return { ...artifactRef(id, digest), name: `sonar-coverage-${attempt}` };
}
export type Upload = ReturnType<typeof uploadIdentity>;
export type Outcome = "downloaded" | "inventory-absent" | "download-absent";
export const outcomes: Readonly<Record<Outcome, number>> = {
  downloaded: 0,
  "inventory-absent": 10,
  "download-absent": 11,
};
export class ReadFailure extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}
const fatal = {
  inventory: { code: 20, message: "Artifact inventory failed" },
  identity: {
    code: 21,
    message: "Malformed inventory or conflicting artifact identity",
  },
  download: { code: 22, message: "Exact-ID artifact download failed" },
  verification: {
    code: 23,
    message: "Archive digest or download path not verified",
  },
  reader: { code: 24, message: "Artifact reader failed" },
} as const;
function fail(which: keyof typeof fatal): never {
  throw new ReadFailure(fatal[which].message, fatal[which].code);
}
function row(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("identity");
  }
  return value as Record<string, unknown>;
}
function admitsUpload(items: unknown, wanted: Upload) {
  const values = row(items).artifacts;
  if (!Array.isArray(values)) {
    fail("identity");
  }
  let found = false;
  for (const raw of values) {
    const item = row(raw);
    if (!natural(item.id) || typeof item.name !== "string" || !item.name) {
      fail("identity");
    }
    if (item.id !== wanted.id && item.name !== wanted.name) {
      continue;
    }
    if (found || item.id !== wanted.id || item.name !== wanted.name) {
      fail("identity");
    }
    const digest = item.digest;
    if (digest !== wanted.digest && digest !== `sha256:${wanted.digest}`) {
      fail("identity");
    }
    found = true;
  }
  return found;
}
export interface ArtifactReader {
  listArtifacts(): Promise<unknown>;
  downloadArtifact(
    id: number,
    options: { path: string; expectedHash: string },
  ): Promise<unknown>;
}
export async function readUpload(
  client: ArtifactReader,
  isNotFound: (error: unknown) => boolean,
  wanted: Upload,
  directory: string,
): Promise<Outcome> {
  const items = await client.listArtifacts().catch(() => fail("inventory"));
  if (!admitsUpload(items, wanted)) {
    return "inventory-absent";
  }
  let result: unknown;
  try {
    result = await client.downloadArtifact(wanted.id, {
      path: directory,
      expectedHash: `sha256:${wanted.digest}`,
    });
  } catch (error) {
    if (isNotFound(error)) {
      return "download-absent";
    }
    fail("download");
  }
  if (
    !result ||
    typeof result !== "object" ||
    !("digestMismatch" in result) ||
    result.digestMismatch !== false ||
    !("downloadPath" in result) ||
    typeof result.downloadPath !== "string" ||
    resolve(result.downloadPath) !== resolve(directory)
  ) {
    fail("verification");
  }
  return "downloaded";
}
function childResult(code: number | null): Outcome {
  for (const [result, value] of Object.entries(outcomes)) {
    if (value === code) {
      return result as Outcome;
    }
  }
  for (const error of Object.values(fatal)) {
    if (error.code === code) {
      throw new ReadFailure(error.message, error.code);
    }
  }
  return fail("reader");
}
// SDK blob retries cannot be disabled or aborted. Kill and join before the directory can be discarded.
export function isolatedReader(
  entry: URL,
  args: readonly string[],
  signal: AbortSignal,
): Promise<Outcome> {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(entry), ...args], {
      stdio: "ignore",
    });
    const abort = () => {
      child.kill("SIGKILL");
    };
    let failedToSpawn = false;
    child.once("error", () => {
      failedToSpawn = true;
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      try {
        signal.throwIfAborted();
        if (failedToSpawn) {
          fail("reader");
        }
        accept(childResult(code));
      } catch (error) {
        reject(error);
      }
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
    }
  });
}
