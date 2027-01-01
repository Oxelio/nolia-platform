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

it("keeps the accessible sibling after a selected detail is withdrawn and recovers on refresh", async () => {
  const data = (v: unknown) => Response.json({ data: v });
  const row = (id: string, name: string) => ({
    id,
    name,
    owner: true,
    state: "available",
    purpose: "",
  });
  const a = row("c5c92051-2c2d-4632-955a-6eba7a32a0f4", "Withdrawn project"),
    b = row("d6c92051-2c2d-4632-955a-6eba7a32a0f4", "Remaining project");
  let withdrawn = false;
  let firstStaleList = true;
  let denied = false;
  await fixture(
    async (host, press) => {
      await press(a.name);
      expect(host.querySelector("article h2")?.textContent).toBe(a.name);
      withdrawn = true;
      await press("Refresh");
      expect(host.textContent).toContain(b.name);
      expect(host.querySelector("article")).toBeNull();
      await press("Refresh");
      await press(b.name);
      expect(host.querySelector("article h2")?.textContent).toBe(b.name);
      denied = true;
      await press("Refresh");
      expect(host.querySelector("article")).toBeNull();
      expect(host.textContent).not.toContain(b.name);
      expect(host.querySelector("form button")?.hasAttribute("disabled")).toBe(
        true,
      );
    },
    async (path) => {
      if (path.endsWith("/identity")) {
        return data("available");
      }
      if (path.endsWith("/")) {
        if (withdrawn && firstStaleList) {
          firstStaleList = false;
          return data([a, b]);
        }
        return data(withdrawn ? [b] : [a, b]);
      }
      if (denied) {
        return new Response(null, { status: 412 });
      }
      if (path.endsWith(a.id) && withdrawn) {
        return new Response(null, { status: 404 });
      }
      return data({
        ...(path.endsWith(a.id) ? a : b),
        members: [],
        offeredToMe: false,
      });
    },
  );
});

it("preserves the pending mutation across refresh, prevents duplicate submission and releases busy on completion", async () => {
  const data = (v: unknown) => Response.json({ data: v });
  const id = "c5c92051-2c2d-4632-955a-6eba7a32a0f4";
  const project = {
    id,
    name: "Project",
    state: "available",
    purpose: "",
    owner: true,
    members: [],
    offeredToMe: false,
  };
  let release: (r: Response) => void = () => undefined;
  let mutationSignal: AbortSignal | undefined;
  let writes = 0;
  await fixture(
    async (host, press) => {
      await press(project.name);
      const grant = Array.from(host.querySelectorAll("button")).find(
        (x) => x.textContent === "Grant read access",
      );
      const form = grant?.closest("form");
      const input = form?.querySelector("input");
      if (!grant || !form || !input) {
        throw Error("Missing grant controls");
      }
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(input, id);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
      );
      expect(writes).toBe(1);
      expect(grant.disabled).toBe(true);
      await press("Refresh");
      expect(mutationSignal?.aborted).toBe(false);
      expect(host.querySelector("article")).not.toBeNull();
      await act(async () => release(data(null)));
      expect(
        Array.from(host.querySelectorAll("button")).find(
          (x) => x.textContent === "Grant read access",
        )?.disabled,
      ).toBe(false);
      await act(async () =>
        host
          .querySelector("article form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
      );
      expect(writes).toBe(2);
      await act(async () => release(data(null)));
    },
    async (path, init) => {
      if (path.endsWith("/identity")) {
        return data("available");
      }
      if (path.endsWith("/")) {
        return data([project]);
      }
      if (path.endsWith("/changes")) {
        writes++;
        mutationSignal = init.signal ?? undefined;
        return new Promise<Response>((r) => {
          release = r;
        });
      }
      return data(project);
    },
  );
});

async function fixture(
  exercise: (
    host: HTMLDivElement,
    press: (name: string) => Promise<void>,
  ) => Promise<void>,
  handler: (path: string, init: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(handler));
  await i18n.changeLanguage("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PrivateProjectsPage subject="current" sessionView="current" />,
      ),
    );
    await exercise(host, async (name) => {
      const b = Array.from(host.querySelectorAll("button")).find(
        (x) => x.textContent === name,
      );
      expect(b).toBeDefined();
      await act(async () => b?.click());
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}
