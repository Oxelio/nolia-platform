// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import i18n from "#app/i18n";

import PrivateProjectsPage from "./PrivateProjectsPage";
it("shows pending or available project access, retires requests on account change and never renders another account's late data", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const id = "c5c92051-2c2d-4632-955a-6eba7a32a0f4";
  const data = (s: unknown) => Response.json({ data: s });
  let pending = true;
  let late: (r: Response) => void = () => undefined;
  let oldSignal: AbortSignal | undefined;
  const fake = vi.fn(async (path: string, init: RequestInit) => {
    const a = new Headers(init.headers).get("x-nolia-session-view");
    expect(init.cache).toBe("no-store");
    expect(init.credentials).toBe("same-origin");
    if (path.endsWith("/identity")) {
      return data(a === "b" || pending ? "pending" : "available");
    }
    if (path.endsWith("/")) {
      oldSignal = init.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        late = resolve;
      });
    }
    throw Error("unexpected detail path");
  });
  vi.stubGlobal("fetch", fake);
  try {
    await act(async () =>
      root.render(<PrivateProjectsPage key="a" subject="A" sessionView="a" />),
    );
    expect(host.textContent).toMatch(/pending/i);
    expect(host.querySelector("form button")?.hasAttribute("disabled")).toBe(
      true,
    );
    pending = false;
    const refresh = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "Refresh",
    );
    await act(async () => refresh?.click());
    expect(oldSignal?.aborted).toBe(false);
    await act(async () =>
      root.render(<PrivateProjectsPage key="b" subject="B" sessionView="b" />),
    );
    expect(oldSignal?.aborted).toBe(true);
    await act(async () =>
      late(
        data([
          {
            id,
            name: "Previous private project",
            purpose: "",
            owner: true,
            state: "available",
          },
        ]),
      ),
    );
    expect(host.textContent).not.toContain("Previous private project");
    expect(host.textContent).toContain("B");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
