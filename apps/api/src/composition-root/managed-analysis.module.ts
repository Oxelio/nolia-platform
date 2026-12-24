import { constants } from "node:fs";
import { open } from "node:fs/promises";

import {
  type Descriptor,
  descriptor,
  fields,
  type RequestBody,
} from "@nolia/managed-analysis";
import type { Redis } from "ioredis";

import { askOllama } from "#adapters/managed-analysis/ollama";
import { Replay } from "#adapters/managed-analysis/replay";
import { ManagedDecision } from "#features/managed-analysis/decision";
const grantPath = "/run/nolia-managed-analysis/records.json";
export async function readActive(
  b: RequestBody,
  d: Descriptor,
  signal: AbortSignal,
  records = grantPath,
): Promise<boolean> {
  // Read a fresh snapshot through the directory mount; atomic replacement/revocation is visible.
  const h = await open(records, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await h.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > 65536) {
      return false;
    }
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await h.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size || signal.aborted) {
      return false;
    }
    const registry: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        buffer.subarray(0, bytesRead),
      ),
    );
    if (
      !fields(registry, [
        "installation",
        "generation",
        "qualifiedUntil",
        "grants",
      ]) ||
      registry["installation"] !== d.installation ||
      registry["generation"] !== d.generation ||
      registry["qualifiedUntil"] !== d.qualifiedUntil ||
      !Array.isArray(registry["grants"])
    ) {
      return false;
    }
    const matching = registry["grants"].filter(
      (g) =>
        fields(g, ["ref", "subject", "scope", "expiresAt"]) &&
        g["ref"] === b.authority.ref,
    );
    const grant = matching[0];
    return (
      matching.length === 1 &&
      grant.subject === b.authority.subject &&
      grant.scope === b.authority.scope &&
      grant.expiresAt === b.authority.expiresAt
    );
  } finally {
    await h.close();
  }
}
export function bindManagedDecision(
  redis: Redis,
  origin: string,
  secret: string,
  encoded: string | undefined,
) {
  if (!encoded) {
    return undefined;
  }
  let d: unknown;
  try {
    d = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!descriptor(d, origin)) {
    return undefined;
  }
  const config = d;
  const replay = new Replay(redis, secret, config.installation);
  void replay.prime().catch(() => undefined);
  return new ManagedDecision({
    describe: () => config,
    grant: readActive,
    claim: (id, s, signal) => replay.claim(id, s, signal),
    release: (id, s) => replay.release(id, s),
    provider: askOllama,
    now: Date.now,
  });
}
