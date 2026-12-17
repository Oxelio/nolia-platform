// Deliberately Node-only and independent of the graph and of package loading.
import { realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { json, within, type WorkspaceLocation } from "./inventory.ts";

type TargetStatus =
  "present" | "not-file" | "missing" | "unsupported" | "disabled";
interface ExportEvidence {
  package: string;
  route: string[];
  target: unknown;
  status: TargetStatus;
}

function isLiteralTarget(
  value: unknown,
  route: readonly string[],
): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("./") &&
    !value.includes("*") &&
    !route.some((key) => key.includes("*")) &&
    !/[\\%?#]/.test(value) &&
    !value
      .slice(2)
      .split("/")
      .some((part) => ["", ".", "..", "node_modules"].includes(part))
  );
}

function targetStatus(
  base: string,
  value: unknown,
  route: readonly string[],
): TargetStatus {
  if (!isLiteralTarget(value, route)) {
    return "unsupported";
  }
  const path = resolve(base, value);
  if (!within(base, path)) {
    return "unsupported";
  }
  let actual;
  try {
    actual = realpathSync(path);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return "missing";
    }
    throw error;
  }
  if (!within(base, actual)) {
    return "unsupported";
  }
  return statSync(actual).isFile() ? "present" : "not-file";
}

function visitExport(
  base: string,
  name: string,
  rows: ExportEvidence[],
  value: unknown,
  route: string[],
): void {
  const record = (status: TargetStatus, target = value) => {
    rows.push({ package: name, route, target, status });
  };
  if (value === null) {
    return record("disabled");
  }
  if (Array.isArray(value)) {
    return record("unsupported", "array fallback");
  }
  if (value === undefined) {
    return record("unsupported", "no exports");
  }
  if (typeof value !== "object") {
    return record(targetStatus(base, value, route));
  }
  const entries = Object.entries(value);
  if (!entries.length) {
    return record("unsupported", "empty exports map");
  }
  for (const [key, child] of entries) {
    visitExport(base, name, rows, child, [...route, key]);
  }
}

export function inspectExports(
  root: string,
  libraries: readonly WorkspaceLocation[],
) {
  const rows: ExportEvidence[] = [];
  for (const { dir, name } of libraries) {
    const base = realpathSync(join(root, dir));
    visitExport(
      base,
      name,
      rows,
      json<{ exports?: unknown }>(join(base, "package.json")).exports,
      [],
    );
  }
  if (!rows.some((row) => row.status === "present")) {
    throw new Error("No positive literal export target evidence");
  }
  return rows;
}
