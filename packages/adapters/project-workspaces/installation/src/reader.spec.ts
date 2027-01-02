import { expect, it, vi } from "vitest";

import { RepositoryObjects } from "./reader.js";
const sha = "1".repeat(40),
  root = "2".repeat(40),
  docs = "3".repeat(40),
  blob = "4".repeat(40),
  head = "5".repeat(40),
  outside = "6".repeat(40);
const project = "a7d95cef-822b-4dbe-a4cb-123456789012",
  name = "np-" + project.replaceAll("-", ""),
  text = "Example Markdown";
function provider() {
  const rootEntries = [
    { path: "docs", type: "tree", mode: "040000", sha: docs },
    { path: "shortcut", type: "blob", mode: "120000", sha: blob, size: 1 },
    ...Array.from({ length: 53 }, (_, i) => ({
      path: "fixture-" + i,
      type: "blob",
      mode: "100644",
      sha: blob,
      size: text.length,
    })),
  ];
  const docEntries = [
    {
      path: "README.md",
      type: "blob",
      mode: "100644",
      sha: blob,
      size: text.length,
    },
  ];
  const fetcher = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input)),
        suffix = url.pathname.split(name)[1];
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "token ordinary",
      );
      expect(init?.method).toBe("GET");
      if (suffix === "/commits" && url.searchParams.has("not")) {
        expect(url.searchParams.get("not")).toBe(head);
        expect(url.searchParams.get("limit")).toBe("1");
        return url.searchParams.get("sha") === sha
          ? Response.json([])
          : url.searchParams.get("sha") === outside
            ? Response.json([{ sha: outside }])
            : new Response(null, { status: 404 });
      }
      if (suffix?.startsWith("/git/trees/")) {
        const id = suffix.split("/").at(-1),
          page = Number(url.searchParams.get("page"));
        const all = id === root ? rootEntries : docEntries,
          entries = all.slice((page - 1) * 50, page * 50);
        expect(url.searchParams.get("recursive")).toBe("false");
        // Match observed Forgejo 15.0.15 exactly, including its non-final truncated flag.
        return Response.json({
          sha: id,
          page,
          total_count: all.length,
          tree: entries.length ? entries : null,
          truncated: entries.length > 0 && all.length > 50,
        });
      }
      const content: Record<string, unknown> = {
        "": {
          id: 12,
          private: true,
          full_name: "nolia-projects/" + name,
          description: "nolia:marker",
          owner: { id: 5 },
          mirror: false,
        },
        "/branches/main": { commit: { id: head } },
        ["/git/commits/" + sha]: { sha, commit: { tree: { sha: root } } },
        ["/git/commits/" + head]: {
          sha: head,
          commit: { tree: { sha: root } },
        },
        ["/git/blobs/" + blob]: {
          sha: blob,
          encoding: "base64",
          size: text.length,
          content: Buffer.from(text).toString("base64"),
        },
        "/commits": [{ sha, commit: { message: "commit" } }],
      };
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
it("pins tree, history, file and local resource to a verified reachable revision", async () => {
  const { reader } = provider();
  expect(await reader().execute({ kind: "open" })).toMatchObject({
    reference: { project, repository: "12", commit: head },
  });
  expect(
    await reader().execute({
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
    await reader().execute({
      kind: "file",
      repository: "12",
      commit: sha,
      path: "docs/README.md",
    }),
  ).toMatchObject({ kind: "text", text });
  expect(
    await reader().execute({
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
  expect(
    await reader().execute({
      kind: "resolve",
      repository: "12",
      commit: sha,
      path: "docs",
    }),
  ).toMatchObject({
    kind: "tree",
    entries: [{ name: "README.md", kind: "file" }],
  });
  expect(
    await reader().execute({
      kind: "resolve",
      repository: "12",
      commit: sha,
      path: "docs/README.md",
    }),
  ).toMatchObject({ kind: "text", text });
});
it("derives the end of pagination from the real provider total, not the truncated flag", async () => {
  const { reader, fetcher } = provider();
  expect(
    await reader().execute({
      kind: "tree",
      repository: "12",
      commit: head,
      path: "",
      page: 2,
    }),
  ).toMatchObject({ kind: "tree", next: null });
  expect(
    await reader().execute({
      kind: "file",
      repository: "12",
      commit: head,
      path: "does-not-exist",
    }),
  ).toMatchObject({ kind: "missing" });
  expect(
    fetcher.mock.calls.some(([url]) => String(url).includes("page=3")),
  ).toBe(false);
  expect(
    await reader().execute({
      kind: "tree",
      repository: "12",
      commit: head,
      path: "",
      page: 3,
    }),
  ).toMatchObject({ kind: "tree", entries: [], next: null });
});
it("does not fetch an arbitrary blob, follow a symlink, disclose an outside commit, or cross repository identities", async () => {
  const { reader, fetcher } = provider();
  expect(
    await reader().execute({
      kind: "file",
      repository: "12",
      commit: sha,
      path: "shortcut",
    }),
  ).toMatchObject({ kind: "unsupported" });
  expect(
    await reader().execute({
      kind: "file",
      repository: "12",
      commit: sha,
      path: "docs/not-there.md",
    }),
  ).toMatchObject({ kind: "missing" });
  await expect(
    reader().execute({
      kind: "file",
      repository: "13",
      commit: sha,
      path: "README.md",
    }),
  ).rejects.toThrow("project.not_found");
  for (const rejected of [outside, "f".repeat(40)]) {
    await expect(
      reader().execute({
        kind: "file",
        repository: "12",
        commit: rejected,
        path: "README.md",
      }),
    ).rejects.toThrow("project.not_found");
  }
  expect(
    fetcher.mock.calls.some(
      ([url]) =>
        String(url).includes("/git/blobs/") ||
        String(url).includes("/git/commits/" + outside),
    ),
  ).toBe(false);
});
