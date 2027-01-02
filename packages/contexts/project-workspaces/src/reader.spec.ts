import { expect, it } from "vitest";

import { parseRead, relativeProjectPath } from "./reader.js";
const commit = "1".repeat(40);
it("accepts only canonical immutable repository selections", () => {
  expect(parseRead({ kind: "open" })).toEqual({ kind: "open" });
  expect(
    parseRead({
      kind: "tree",
      repository: "12",
      commit,
      path: "docs",
      page: 2,
    }),
  ).toMatchObject({ page: 2 });
  expect(
    parseRead({ kind: "resolve", repository: "12", commit, path: "docs" }),
  ).toMatchObject({ kind: "resolve" });
  for (const input of [
    { kind: "open", url: "https://outside.invalid" },
    { kind: "file", repository: "12", commit: "main", path: "docs/README.md" },
    { kind: "file", repository: "12", commit, path: "../other" },
    { kind: "file", repository: "12", commit, path: "a\\b" },
    { kind: "file", repository: "12", commit, path: "" },
    { kind: "tree", repository: "12", commit, path: "docs", page: 101 },
    { kind: "history", repository: "12", commit, path: "docs", page: 1 },
  ]) {
    expect(() => parseRead(input)).toThrow("project.invalid");
  }
});
it("resolves relative navigation without a URL, traversal or network destination", () => {
  expect(relativeProjectPath("docs/chapters/one.md", "../picture.png")).toBe(
    "docs/picture.png",
  );
  expect(relativeProjectPath("docs/README.md", "chapter.md#heading")).toBe(
    "docs/chapter.md",
  );
  expect(relativeProjectPath("docs/README.md", "#heading")).toBe(
    "docs/README.md",
  );
  for (const bad of [
    "https://example.invalid/x",
    "//example.invalid",
    "%2f%2fexample.invalid",
    "../../private",
    "%2e%2e/%2e%2e/f",
    "file:///tmp/x",
    "javascript:alert(1)",
    "a%5cb",
    "?query=x",
  ]) {
    expect(relativeProjectPath("docs/README.md", bad)).toBeNull();
  }
});
