// @vitest-environment jsdom
import type { ContextReference, ReadQuery } from "@nolia/project-workspaces";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import i18n from "#app/i18n";

import PrivateRepositoryReader from "./PrivateRepositoryReader";
const ref: ContextReference = {
  project: "fixture-project",
  repository: "12",
  commit: "1".repeat(40),
  path: "",
};
const doc =
  "# Retained document\n\n![Transient](temporary.png)\n\n![Denied](denied.png)\n";
it("reopens a copied folder as a tree and keeps a document after transient asset failure, but retires it on authority loss", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let revoked = false;
  const requests = vi.fn(async (_url: string, init: RequestInit) => {
    const query = JSON.parse(String(init.body)) as ReadQuery;
    const data = (value: unknown) => Response.json({ data: value });
    if (query.kind === "open") {
      return data({ kind: "open", reference: ref });
    }
    const reference = { ...ref, path: query.path };
    if (
      query.path.endsWith("temporary.png") ||
      query.path.endsWith("denied.png")
    ) {
      return new Response(null, {
        status: revoked && query.path.endsWith("denied.png") ? 404 : 503,
      });
    }
    if (query.path === "docs/guide.md") {
      return data({ kind: "text", reference, text: doc });
    }
    return data({
      kind: "tree",
      reference,
      entries:
        query.path === "docs"
          ? [{ name: "guide.md", kind: "file" }]
          : [{ name: "docs", kind: "directory" }],
      next: null,
    });
  });
  vi.stubGlobal("fetch", requests);
  const press = async (name: string) => {
    const button = Array.from(host.querySelectorAll("button")).find(
      (x) => x.textContent === name,
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
  };
  const waitFor = async (text: string) =>
    vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.textContent).toContain(text);
    });
  const openReference = async (path: string) => {
    const field = host.querySelectorAll("textarea")[1];
    expect(field).toBeDefined();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(field, JSON.stringify({ ...ref, path }));
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Open");
  };
  try {
    await act(async () =>
      root.render(
        <PrivateRepositoryReader
          project={ref.project}
          sessionView="fixture-session"
        />,
      ),
    );
    await waitFor("Repository tree");
    await press("docs/");
    await waitFor("guide.md");
    await openReference("docs");
    await waitFor("guide.md");
    expect(
      JSON.parse(String(requests.mock.calls.at(-1)?.[1].body)),
    ).toMatchObject({ kind: "resolve", path: "docs" });
    await openReference("docs/guide.md");
    await waitFor("Retained document");
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(
        requests.mock.calls.some(([, init]) =>
          String(init.body).includes("denied.png"),
        ),
      ).toBe(true);
    });
    expect(host.textContent).toContain("Retained document");
    expect(host.textContent).not.toContain("Access withdrawn");
    revoked = true;
    await openReference("docs/guide.md");
    await waitFor("Access withdrawn or repository unavailable.");
    expect(host.textContent).not.toContain("Retained document");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
