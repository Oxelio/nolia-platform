// Deliberately Node-only and independent of the graph and of package loading.
import { realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { json, within } from "./inventory.mjs";

export function inspectExports(root, libraries) {
  const rows = [];
  for (const { dir, name } of libraries) {
    const base = realpathSync(join(root, dir));
    const visit = (value, route) => {
      const record = (status, target = value) =>
        rows.push({ package: name, route, target, status });
      if (value === null) return record("disabled");
      if (Array.isArray(value) || value === undefined)
        return record(
          "unsupported",
          Array.isArray(value) ? "array fallback" : "no exports",
        );
      if (typeof value === "object") {
        const entries = Object.entries(value);
        if (!entries.length) return record("unsupported", "empty exports map");
        for (const [key, child] of entries) visit(child, [...route, key]);
        return;
      }
      if (
        typeof value !== "string" ||
        !value.startsWith("./") ||
        value.includes("*") ||
        route.some((k) => k.includes("*")) ||
        /[\\%?#]/.test(value) ||
        value
          .slice(2)
          .split("/")
          .some((part) => ["", ".", "..", "node_modules"].includes(part))
      ) {
        return record("unsupported");
      }
      const path = resolve(base, value);
      if (!within(base, path)) return record("unsupported");
      let actual;
      try {
        actual = realpathSync(path);
      } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR")
          return record("missing");
        throw error;
      }
      if (!within(base, actual)) return record("unsupported");
      return record(statSync(actual).isFile() ? "present" : "not-file");
    };
    visit(json(join(base, "package.json")).exports, []);
  }
  if (!rows.some((row) => row.status === "present"))
    throw new Error("No positive literal export target evidence");
  return rows;
}
