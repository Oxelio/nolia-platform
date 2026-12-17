// Deliberately Node-only and independent of the graph and of package loading.
import { realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { json, within } from "./inventory.mjs";

function isLiteralTarget(value, route) {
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

function targetStatus(base, value, route) {
  if (!isLiteralTarget(value, route)) return "unsupported";
  const path = resolve(base, value);
  if (!within(base, path)) return "unsupported";
  let actual;
  try {
    actual = realpathSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return "missing";
    throw error;
  }
  if (!within(base, actual)) return "unsupported";
  return statSync(actual).isFile() ? "present" : "not-file";
}

function visitExport(base, name, rows, value, route) {
  const record = (status, target = value) =>
    rows.push({ package: name, route, target, status });
  if (value === null) return record("disabled");
  if (Array.isArray(value)) return record("unsupported", "array fallback");
  if (value === undefined) return record("unsupported", "no exports");
  if (typeof value !== "object")
    return record(targetStatus(base, value, route));
  const entries = Object.entries(value);
  if (!entries.length) return record("unsupported", "empty exports map");
  for (const [key, child] of entries)
    visitExport(base, name, rows, child, [...route, key]);
}

export function inspectExports(root, libraries) {
  const rows = [];
  for (const { dir, name } of libraries) {
    const base = realpathSync(join(root, dir));
    visitExport(base, name, rows, json(join(base, "package.json")).exports, []);
  }
  if (!rows.some((row) => row.status === "present"))
    throw new Error("No positive literal export target evidence");
  return rows;
}
