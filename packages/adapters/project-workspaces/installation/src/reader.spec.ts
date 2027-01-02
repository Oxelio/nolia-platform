import { expect, it, vi } from "vitest";

import { RepositoryObjects } from "./reader.js";
const sha = "1".repeat(40),
  root = "2".repeat(40),
  docs = "3".repeat(40),
  blob = "4".repeat(40);
const project = "a7d95cef-822b-4dbe-a4cb-123456789012",
  name = "np-" + project.replaceAll("-", "");
const text = "Example Markdown";
function provider() {
  const fetcher = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input)),
        suffix = url.pathname.split(name)[1];
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "token ordinary",
      );
      expect(init?.method).toBe("GET");
      const content: sRecord = {
        "": {
          id: 12,
          private: true,
          full_name: "nolia-projects/" + name,
          description: "nolia:marker",
          owner: { id: 5 },
          mirror: false,
        },
        "/branches/main": { commit: { id: sha } },
        ["/git/commits/" + sha]: { sha, commit: { tree: { sha: root } } },
        ["/git/trees/" + root]: {
          tree: [
            { path: "docs", type: "tree", mode: "040000", sha: docs },
            {
              path: "shortcut",
              type: "blob",
              mode: "120000",
              sha: blob,
              size: 1,
            },
          ],
          truncated: false,
        },
        ["/git/trees/" + docs]: {
          tree: [
            {
              path: "README.md",
              type: "blob",
              mode: "100644",
              sha: blob,
              size: text.length,
            },
          ],
          truncated: false,
        },
        ["/git/blobs/" + blob]: {
          sha: blob,
          encoding: "base64",
          size: text.length,
          content: Buffer.from(text).toString("base64"),
        },
        "/commits": [{ sha, commit: { message: "commit" } }],
      };
      if (suffix && suffix.startsWith("/git/trees/")) {
        expect(url.searchParams.get("recursive")).toBe("false");
      }
      if (suffix === "/commits") {
        expect(url.searchParams.get("sha")).toBe(sha);
      }
      return suffix !== undefined && Object.hasOwn(content, suffix)
        ? Response.json(content[suffix])
        : new Response(null, { status: 404 });
    },
  );
  return {
    fetcher,
    reader: () =>
      new RepositoryObjects(
        "ordinary",
        project,
        "12",
        "nolia-projects",
        "marker",
        "5",
        fetcher as typeof fetch,
      ),
  };
}
type sRecord = Record<string, unknown>;
it("pins tree, history, file and local resource to an immutable commit", async () => {
  const { reader } = provider();
  const r = reader();
  expect(await r.execute({ kind: "open" })).toMatchObject({
    reference: { project, repository: "12", commit: sha },
  });
  expect(
    await r.execute({
      kind: "tree",
      repository: "12",
      commit: sha,
      path: "docs",
      page: 1,
    }),
  ).toMatchObject({
    kind: "tree",
    entries: [{ name: "README.md", kind: "file" }],
  });
  expect(
    await r.execute({
      kind: "file",
      repository: "12",
      commit: sha,
      path: "docs/README.md",
    }),
  ).toMatchObject({ kind: "text", text });
  expect(
    await r.execute({
      kind: "history",
      repository: "12",
      commit: sha,
      path: "",
      page: 1,
    }),
  ).toMatchObject({
    kind: "history",
    commits: [{ commit: sha, message: "commit" }],
  });
});
it("does not fetch an arbitrary blob, follow a symlink, or cross repository identities", async () => {
  const { reader, fetcher } = provider();
  const r = reader();
  expect(
    await r.execute({
      kind: "file",
      repository: "12",
      commit: sha,
      path: "shortcut",
    }),
  ).toMatchObject({ kind: "unsupported" });
  expect(
    await r.execute({
      kind: "file",
      repository: "12",
      commit: sha,
      path: "docs/not-there.md",
    }),
  ).toMatchObject({ kind: "missing" });
  await expect(
    r.execute({
      kind: "file",
      repository: "13",
      commit: sha,
      path: "README.md",
    }),
  ).rejects.toThrow("project.not_found");
  expect(
    fetcher.mock.calls.some(([url]) => String(url).includes("/git/blobs/")),
  ).toBe(false);
});
