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

it("keeps the creation idempotency key after a retry and clears it only when the payload changes or creation succeeds", async () => {
  const id = "c5c92051-2c2d-4632-955a-6eba7a32a0f4",
    body = (v: unknown) => Response.json({ data: v });
  const row = {
    id,
    name: "My project",
    purpose: "Scope",
    owner: true,
    state: "pending",
    members: [],
    offeredToMe: false,
  };
  const attempts: Record<string, string>[] = [];
  let created = false;
  await fixture(
    async (host, press) => {
      const form = host.querySelector("form");
      if (!form) {
        throw Error("create form missing");
      }
      const fields = Array.from(form.querySelectorAll("input"));
      await inputValue(fields[0], "My project");
      await inputValue(fields[1], "Scope");
      await press("Create private project");
      expect(attempts).toHaveLength(1);
      await press("Create private project");
      expect(attempts).toHaveLength(2);
      expect(attempts[1]?.["key"]).toBe(attempts[0]?.["key"]);
      await inputValue(fields[1], "Scope changed");
      await press("Create private project");
      expect(attempts).toHaveLength(3);
      expect(attempts[2]?.["key"]).not.toBe(attempts[1]?.["key"]);
      expect(host.querySelector("article h2")?.textContent).toBe("My project");
      expect(fields[0]?.value).toBe("");
      expect(fields[1]?.value).toBe("");
    },
    async (path, init) => {
      if (path.endsWith("/identity")) {
        return body("available");
      }
      if (path.endsWith("/") && init.method === "POST") {
        attempts.push(JSON.parse(String(init.body)));
        if (attempts.length < 3) {
          return new Response(null, { status: 503 });
        }
        created = true;
        return body(row);
      }
      if (path.endsWith("/")) {
        return body(created ? [row] : []);
      }
      return body(row);
    },
  );
});
it("sends explicit owner and reader decisions only, and removes all details if a write is no longer authorized", async () => {
  const id = "c5c92051-2c2d-4632-955a-6eba7a32a0f4",
    peer = "d6c92051-2c2d-4632-955a-6eba7a32a0f4",
    body = (v: unknown) => Response.json({ data: v });
  let owner = true;
  let removal = false;
  let denied = false;
  const writes: unknown[] = [];
  const row = { id, name: "Project", purpose: "", state: "available" };
  await fixture(
    async (host, press) => {
      await press("Project");
      await press("Withdraw access");
      expect(writes.at(-1)).toEqual({ kind: "withdraw", subject: peer });
      await press("Offer ownership transfer");
      expect(writes.at(-1)).toEqual({ kind: "offer-transfer", subject: peer });
      const confirm = host.querySelector<HTMLInputElement>(
        "input[aria-label='Removal confirmation']",
      );
      if (!confirm) {
        throw Error("missing deletion confirmation");
      }
      expect(
        Array.from(host.querySelectorAll("button")).find(
          (x) => x.textContent === "Confirm permanent removal",
        )?.disabled,
      ).toBe(true);
      await inputValue(confirm, id);
      await press("Confirm permanent removal");
      expect(writes.at(-1)).toEqual({ kind: "remove", confirmation: id });
      expect(host.querySelector("article")).toBeNull();
      removal = false;
      owner = false;
      await press("Refresh");
      await press("Project");
      expect(host.textContent).not.toContain("Offer ownership transfer");
      denied = true;
      await press("Accept ownership");
      expect(writes.at(-1)).toEqual({ kind: "accept-transfer" });
      expect(host.querySelector("article")).toBeNull();
      expect(host.textContent).not.toContain("Project · Available");
    },
    async (path, init) => {
      if (path.endsWith("/identity")) {
        return body("available");
      }
      if (path.endsWith("/")) {
        return body(removal ? [] : [{ ...row, owner }]);
      }
      if (path.endsWith("/changes")) {
        const command = JSON.parse(String(init.body));
        writes.push(command);
        if (command.kind === "remove") {
          removal = true;
        }
        if (denied) {
          return new Response(null, { status: 412 });
        }
        return body(null);
      }
      return body({
        ...row,
        owner,
        members: owner
          ? [
              { subject: "current", state: "active" },
              { subject: peer, state: "active" },
            ]
          : [],
        offeredToMe: !owner,
      });
    },
  );
});
async function inputValue(
  input: HTMLInputElement | undefined | null,
  value: string,
) {
  if (!input) {
    throw Error("missing input");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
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
