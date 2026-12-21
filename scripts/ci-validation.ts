import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assembleCoverage,
  nativeCoverage,
  workspaceCoverage,
} from "./ci-lane-coverage.ts";
import {
  artifactRef,
  digest,
  encode,
  record,
  type RunStamp,
  runStamp,
} from "./ci-run-stamp.ts";
import { createIdentity } from "./pr-validation-evidence.ts";

export const roles = [
  ["validate", "primary"],
  ["runtime-installation", "runtime"],
  ["node-compatibility", "node24"],
] as const;
function outputs(needs: Record<string, unknown>, key: string, stamp: RunStamp) {
  const job = record(needs[key]),
    out = record(job.outputs);
  assert.equal(job.result, "success", "Required job did not succeed: " + key);
  assert.equal(out.stamp, digest(encode(stamp)), "Stale job outputs: " + key);
  return out;
}
const ref = (out: Record<string, unknown>, role: string) =>
  artifactRef(out[role + "_id"], out[role + "_digest"]);
export function fullReceipt(input: unknown, stamp: RunStamp) {
  const needs = record(input);
  const [primary, runtime, node24, coverage] = [
    "validate",
    "runtime-installation",
    "node-compatibility",
    "coverage",
  ].map((key) => outputs(needs, key, stamp)) as [
    Record<string, unknown>,
    Record<string, unknown>,
    Record<string, unknown>,
    Record<string, unknown>,
  ];
  const identities = {
    primary: ref(primary, "identity"),
    runtime: ref(runtime, "identity"),
    node24: ref(node24, "identity"),
  };
  const consumed = {
    workspace: ref(primary, "pack"),
    native: ref(runtime, "pack"),
    type: ref(primary, "type"),
    lcov: ref(coverage, "lcov"),
  };
  for (const hash of [
    coverage.inventory,
    coverage.lcov_content,
    primary.type_content,
  ]) {
    assert(
      typeof hash === "string" && /^[a-f0-9]{64}$/u.test(hash),
      "Missing consumed fingerprint",
    );
  }
  assert.equal(
    new Set(
      [...Object.values(identities), ...Object.values(consumed)].map(
        (r) => r.id,
      ),
    ).size,
    7,
    "Duplicate artifact IDs",
  );
  return {
    version: 2,
    stamp,
    identities,
    consumed,
    inventory: coverage.inventory,
    lcov: coverage.lcov_content,
    type: primary.type_content,
  };
}
export function completionKey(
  stamp: Pick<RunStamp, "run" | "attempt" | "candidate" | "control">,
) {
  return [stamp.run, stamp.attempt, stamp.candidate, stamp.control].join(":");
}
function saveJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, encode(data), { flag: "wx" });
}
export async function ciValidation(
  command: string | undefined,
  root = process.cwd(),
  env = process.env,
) {
  assert(env.RUNNER_TEMP && env.GITHUB_OUTPUT, "Missing Actions paths");
  const outputPath = env.GITHUB_OUTPUT;
  const scratch = env.RUNNER_TEMP,
    stamp = runStamp(root, env);
  const output = (key: string, value: string | number) => {
    assert(!String(value).includes("\n"));
    appendFileSync(outputPath, key + "=" + value + "\n");
  };
  if (command === "identity") {
    const job = env.VALIDATION_JOB;
    assert(
      roles.some(([, name]) => name === job),
      "Unknown installation lane",
    );
    const payloadPath = env.GITHUB_EVENT_PATH;
    if (stamp.pr) {
      assert(payloadPath, "Missing PR event input");
    }
    const info =
      stamp.pr && payloadPath
        ? createIdentity({
            env,
            payload: JSON.parse(readFileSync(payloadPath, "utf8")),
            checkout: stamp.candidate,
            parents: stamp.parents,
            tree: stamp.tree,
          })
        : { version: 2, job };
    saveJson(join(scratch, "pr-validation-identity/identity.json"), {
      ...info,
      stamp,
    });
    return;
  }
  if (command === "workspace") {
    assert.equal(process.versions.node.split(".")[0], "26");
    assert(env.npm_execpath, "Missing locked pnpm launcher");
    await workspaceCoverage(root, join(scratch, "workspace-pack"), stamp, env);
    return;
  }
  if (command === "native") {
    assert.equal(process.versions.node.split(".")[0], "26");
    await nativeCoverage(root, join(scratch, "native-pack"), stamp);
    return;
  }
  if (command === "inputs" || command === "assemble") {
    const needs = record(JSON.parse(env.VALIDATION_NEEDS ?? "null"));
    const [workspace, native] = ["validate", "runtime-installation"].map(
      (key) => ref(outputs(needs, key, stamp), "pack").id,
    );
    assert.notEqual(workspace, native, "Duplicate coverage pack IDs");
    if (command === "inputs") {
      return;
    }
    const result = await assembleCoverage(
      root,
      join(scratch, "workspace-pack"),
      join(scratch, "native-pack"),
      stamp,
    );
    output("inventory", result.inventory);
    output("lcov_content", result.lcov);
    return;
  }
  if (command === "complete") {
    const receipt = fullReceipt(
      JSON.parse(env.VALIDATION_NEEDS ?? "null"),
      stamp,
    );
    saveJson(join(scratch, "consumption/identity.json"), receipt);
    output("receipt", completionKey(stamp));
    return;
  }
  assert.equal(command, "stamp", "Unknown proof command");
  output("stamp", digest(encode(stamp)));
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await ciValidation(process.argv[2]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
