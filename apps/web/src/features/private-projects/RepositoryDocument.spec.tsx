// @vitest-environment jsdom
import type {
  ContextReference,
  RepositoryRead,
} from "@nolia/project-workspaces";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import RepositoryDocument, { type Read } from "./RepositoryDocument";

const reference: ContextReference = {
  project: "fixture",
  repository: "12",
  commit: "a".repeat(40),
  path: "docs/guide.md",
};
const next = vi.fn<(path: string) => void>();
const createURL = vi.fn<(blob: Blob) => string>();
const revokeURL = vi.fn<(url: string) => void>();
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  createURL.mockReturnValue("blob:private-fixture");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = createURL;
      static override revokeObjectURL = revokeURL;
    },
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function renderDoc(source: string, read: Read) {
  await act(async () =>
    root.render(
      <RepositoryDocument
        reference={reference}
        source={source}
        read={read}
        open={next}
      />,
    ),
  );
}
async function press(name: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === name,
  );
  expect(button).toBeDefined();
  await act(async () => button?.click());
}
it("navigates repository links, loads scoped images as revocable blobs and keeps external references inert", async () => {
  const content =
    "[Next](next.md) · [Elsewhere](https://docs.example.invalid)\n\n![Map](map.png) · ![Remote](https://images.example.invalid/map.png)\n\n`plain`";
  const read = vi.fn<Read>(async () => ({
    kind: "image",
    reference,
    mime: "image/png",
    base64: "AA==",
  }));
  await renderDoc(content, read);
  await press("Next");
  expect(next).toHaveBeenCalledExactlyOnceWith("docs/next.md");
  expect(read).toHaveBeenCalledTimes(1);
  const request = read.mock.calls[0];
  if (!request) {
    throw new Error("Missing image read");
  }
  const [query, signal] = request;
  expect(query).toEqual({
    kind: "file",
    repository: reference.repository,
    commit: reference.commit,
    path: "docs/map.png",
  });
  expect(signal.aborted).toBe(false);
  expect(host.querySelector("img")?.getAttribute("src")).toBe(
    "blob:private-fixture",
  );
  expect(createURL.mock.calls[0]?.[0].type).toBe("image/png");
  expect(host.querySelectorAll("a, img").length).toBe(1);
  expect(host.textContent).toContain("Elsewhere");
  expect(host.textContent).toContain("Remote");
  expect(host.querySelector("code")?.textContent).toBe("plain");
  await press("Source");
  expect(host.querySelector("pre")?.textContent).toBe(content);
  expect(revokeURL).toHaveBeenCalledExactlyOnceWith("blob:private-fixture");
  expect(host.querySelector("img")).toBeNull();
  await press("Markdown");
  expect(read).toHaveBeenCalledTimes(2);
});
it("retires the outstanding image read rather than showing late bytes in a new selection", async () => {
  let complete!: (result: RepositoryRead) => void;
  const read = vi.fn<Read>(
    () =>
      new Promise<RepositoryRead>((resolve) => {
        complete = resolve;
      }),
  );
  await renderDoc("![Preview](old.png)", read);
  expect(host.textContent).toContain("Preview");
  const signal = read.mock.calls[0]?.[1];
  await renderDoc("New selection", read);
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    complete({ kind: "image", reference, mime: "image/png", base64: "AA==" }),
  );
  expect(host.textContent).toContain("New selection");
  expect(host.querySelector("img")).toBeNull();
  expect(createURL).not.toHaveBeenCalled();
});
it.each([
  "x".repeat(65537),
  "![Map](map.png)\n".repeat(17),
  "```mermaid\nflowchart LR\nA-->B\n```\n".repeat(5),
])(
  "keeps oversized documents available as source without scheduling resources",
  async (content) => {
    const read = vi.fn<Read>();
    await renderDoc(content, read);
    expect(host.querySelector("pre")?.textContent).toBe(content);
    expect(read).not.toHaveBeenCalled();
    expect(host.querySelector("img")).toBeNull();
  },
);
it("displays diagram output only as an image and releases the worker and URL when switching to source", async () => {
  const terminate = vi.fn(),
    send = vi.fn();
  const workers: {
    onmessage: ((event: MessageEvent<unknown>) => void) | null;
  }[] = [];
  class LocalWorker {
    onmessage = null;
    onerror = null;
    postMessage = send;
    terminate = terminate;
    constructor() {
      workers.push(this);
    }
  }
  vi.stubGlobal("Worker", LocalWorker);
  const diagram = "flowchart LR\n A-->B";
  await renderDoc("```mermaid\n" + diagram + "\n```", vi.fn<Read>());
  expect(send).toHaveBeenCalledExactlyOnceWith(diagram + "\n");
  expect(host.querySelector("pre")?.textContent).toContain(diagram);
  await act(async () =>
    workers[0]?.onmessage?.(new MessageEvent("message", { data: "<svg/>" })),
  );
  expect(
    host.querySelector('img[alt="Mermaid diagram"]')?.getAttribute("src"),
  ).toBe("blob:private-fixture");
  expect(host.querySelector("svg")).toBeNull();
  expect(createURL.mock.calls[0]?.[0].type).toBe("image/svg+xml");
  expect(terminate).toHaveBeenCalled();
  await press("Source");
  expect(revokeURL).toHaveBeenCalledExactlyOnceWith("blob:private-fixture");
});
