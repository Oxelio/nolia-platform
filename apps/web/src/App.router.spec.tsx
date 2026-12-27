// @vitest-environment jsdom
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter, Router } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App";
import { profileChanges } from "./features/profile-presentation/changes";
import { CatalogueHandoff } from "./features/profile-presentation/personal";
import i18n from "./i18n";
import { announceSessionChange } from "./lib/session-change";
import type { CurrentUser } from "./services/api";

const account = (id: string): CurrentUser => ({
  userId: id,
  sessionView: "view:" + id,
  email: null,
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  role: "user",
  isEmailVerified: false,
  loginIdentifiers: [],
});
const me = "/v1/iam/me",
  unread = "/v1/notifications/unread-count",
  signin = "/v1/iam/signin",
  mfa = "/v1/iam/mfa/challenge/verify",
  caps = "/v1/iam/capabilities";
const response = (data: unknown) => Response.json({ data });
const error = (status: number, code: string) =>
  Response.json({ error: { code } }, { status });
const refuse = () => error(401, "authentication.unauthorized");
function deferred<T>() {
  let resolve!: (x: T) => void;
  const promise = new Promise<T>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}
let client: QueryClient, root: Root, host: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  window.history.replaceState(null, "", "/ai/router");
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});
async function mount() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>,
    ),
  );
}
const editor = () => host.querySelector<HTMLTextAreaElement>("#routing-editor");
async function waitEditor() {
  await vi.waitFor(async () => {
    await settle();
    expect(editor()).not.toBeNull();
  });
}
async function settle() {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}
async function input(
  el: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
) {
  if (!el) {
    throw new Error("Missing input");
  }
  const set = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(el),
    "value",
  )?.set;
  await act(async () => {
    set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(el: HTMLElement | null | undefined) {
  if (!el) {
    throw new Error("Missing shell control");
  }
  await act(async () => el.click());
}
function stub(
  handle: (path: string, init: RequestInit) => Response | Promise<Response>,
) {
  const f = vi.fn(async (path: string, init: RequestInit) =>
    handle(path, init),
  );
  vi.stubGlobal("fetch", f);
  return f;
}
const publicCaps = () => response({ allowedLoginIdentifiers: ["email"] });
describe("integrated private router in the ordinary shell", () => {
  it("preserves a paused/pending deep link, waits for IAM, permits an ordinary user and adds no fetch on editing or assessment", async () => {
    onlineManager.setOnline(false);
    const pending = deferred<Response>();
    const f = stub((p) =>
      p === me ? pending.promise : response({ count: 0 }),
    );
    await mount();
    expect(f).not.toHaveBeenCalled();
    expect(host.querySelector("main output")?.textContent).toBe(
      i18n.t("common.loading"),
    );
    expect(editor()).toBeNull();
    expect(location.pathname).toBe("/ai/router");
    await act(async () => onlineManager.setOnline(true));
    expect(editor()).toBeNull();
    await act(async () => pending.resolve(response(account("one"))));
    await waitEditor();
    expect(host.querySelector("main output")).toBeNull();
    expect(
      Array.from(host.querySelectorAll("nav a")).some(
        (a) => a.textContent === "AI Router",
      ),
    ).toBe(true);
    await input(editor(), "not-for-transport");
    await click(
      Array.from(host.querySelectorAll("button")).find(
        (b) => b.textContent === "Assess this request",
      ),
    );
    expect(host.textContent).toContain("Where may the original go?");
    expect(f.mock.calls.map(([p]) => p)).toEqual([me, unread]);
    for (const [, init] of f.mock.calls) {
      expect(init).toMatchObject({
        method: "GET",
        credentials: "include",
        headers: {},
      });
      expect(init.body).toBeUndefined();
    }
    await act(async () => {
      client.setQueryData(["currentUser"], account("two"));
    });
    await vi.waitFor(() => expect(editor()?.value).toBe(""));
    expect(host.textContent).not.toContain("Where may the original go?");
  });
  it.each([
    [503, "authentication.unauthorized"],
    [401, "authorization.forbidden"],
    [403, "authorization.forbidden"],
  ])(
    "does not mistake unavailable IAM resolution (%i/%s) for confirmed sign-out",
    async (status, code) => {
      stub(() => error(status, code));
      await mount();
      await vi.waitFor(() =>
        expect(host.querySelector('[role="alert"]')).not.toBeNull(),
      );
      expect(location.pathname).toBe("/ai/router");
      expect(editor()).toBeNull();
    },
  );
  it("retires the cached identity and the mounted interaction on the real HTTP adapter's specific shell refusal; ignores a late previous identity response", async () => {
    const pendingMe = deferred<Response>();
    let reads = 0,
      mode = "ok";
    const f = stub((p) => {
      if (p === me) {
        return ++reads === 1 ? response(account("one")) : pendingMe.promise;
      }
      if (p === caps) {
        return publicCaps();
      }
      if (p === unread) {
        if (mode === "network") {
          throw new TypeError("offline");
        }
        if (mode === "500") {
          return error(500, "authentication.unauthorized");
        }
        if (mode === "resource") {
          return error(403, "authorization.forbidden");
        }
        return mode === "refused" ? refuse() : response({ count: 0 });
      }
      throw new Error("Unscheduled test request");
    });
    await mount();
    await waitEditor();
    await input(editor(), "private-current");
    for (mode of ["500", "resource", "network"]) {
      await act(async () => {
        await client.invalidateQueries({ queryKey: ["notification-unread"] });
      });
      expect(editor()?.value).toBe("private-current");
    }
    // Keep the existing IAM read pending until after the protected count has refused the session.
    void client.invalidateQueries({ queryKey: ["currentUser"] });
    await vi.waitUntil(() => reads === 2);
    mode = "refused";
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["notification-unread"] });
    });
    expect(client.getQueryData(["currentUser"])).toBeNull();
    expect(editor()).toBeNull();
    await act(async () => pendingMe.resolve(response(account("one"))));
    await vi.waitFor(() =>
      expect(location.pathname + location.search).toBe(
        "/signin?destination=ai-router",
      ),
    );
    expect(client.getQueryData(["currentUser"])).toBeNull();
    expect(f.mock.calls.filter(([p]) => p === me)).toHaveLength(2);
    mode = "ok";
    await act(async () => {
      client.setQueryData(["currentUser"], account("one"));
    });
    await waitEditor();
    expect(editor()?.value).toBe("");
  });
  it.each(["/ai/router", "/AI/Router/", "/ai/router///"])(
    "clears a matched route before navigation or identity revalidation completes (%s)",
    async (path) => {
      const delayed = deferred<Response>();
      let identityReads = 0;
      let signedOut = false;
      stub((p) => {
        if (p === me) {
          return ++identityReads === 1
            ? response(account("ordinary"))
            : delayed.promise;
        }
        return signedOut ? refuse() : response({ count: 0 });
      });
      // This ordinary in-memory navigator records redirects but never commits them.
      const navigator = {
        createHref: () => "/",
        go: vi.fn(),
        push: vi.fn(),
        replace: vi.fn(),
      };
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <Router location={path} navigator={navigator}>
              <App />
            </Router>
          </QueryClientProvider>,
        ),
      );
      await waitEditor();
      await input(editor(), "synthetic interaction");
      void client.invalidateQueries({ queryKey: ["currentUser"] });
      await vi.waitUntil(() => identityReads === 2);
      signedOut = true;
      await act(async () => {
        await client.invalidateQueries({ queryKey: ["notification-unread"] });
      });
      expect(navigator.replace).toHaveBeenCalled();
      expect(editor()).toBeNull();
      expect(client.getQueryData(["currentUser"])).toBeNull();
      await act(async () => delayed.resolve(response(account("ordinary"))));
      expect(editor()).toBeNull();
      expect(client.getQueryData(["currentUser"])).toBeNull();
    },
  );
  it("discards the form synchronously on pagehide, and a persisted pageshow uses a new ordinary IAM read before displaying anything", async () => {
    const pending = deferred<Response>();
    let reads = 0;
    stub((p) =>
      p === me
        ? ++reads === 1
          ? response(account("one"))
          : pending.promise
        : response({ count: 0 }),
    );
    await mount();
    await waitEditor();
    await input(editor(), "before-freeze");
    await act(async () => {
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      );
    });
    expect(editor()).toBeNull();
    expect(client.getQueryData(["currentUser"])).toBeUndefined();
    expect(reads).toBe(1);
    await act(async () => {
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      );
    });
    expect(editor()).toBeNull();
    await act(async () => pending.resolve(response(account("one"))));
    await waitEditor();
    expect(editor()?.value).toBe("");
    expect(reads).toBe(2);
  });
  it.each([false, true])(
    "continues after password or MFA (MFA=%s), without including incoming router query or fragment",
    async (challenged) => {
      window.history.replaceState(
        null,
        "",
        "/ai/router?untrusted=value#discard",
      );
      let authenticated = false;
      const f = stub((p) => {
        if (p === me) {
          return authenticated ? response(account("ordinary")) : refuse();
        }
        if (p === caps) {
          return publicCaps();
        }
        if (p === signin) {
          if (challenged) {
            return response({
              mfaRequired: true,
              challengeId: "controlled",
              expiresAt: "2099",
            });
          }
          authenticated = true;
          return new Response(null, { status: 204 });
        }
        if (p === mfa) {
          authenticated = true;
          return new Response(null, { status: 204 });
        }
        return response({ count: 0 });
      });
      await mount();
      await vi.waitUntil(() => location.pathname === "/signin");
      await settle();
      await vi.waitFor(() =>
        expect(host.querySelector('input[type="password"]')).not.toBeNull(),
      );
      expect(location.search).toBe("?destination=ai-router");
      expect(location.hash).toBe("");
      const login = host.querySelector<HTMLInputElement>(
        'input[name="loginValue"]',
      );
      await input(login, "qa@example.invalid");
      await input(
        host.querySelector<HTMLInputElement>('input[type="password"]'),
        "synthetic-password",
      );
      await act(async () => {
        host
          .querySelector("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      });
      if (challenged) {
        await vi.waitFor(() =>
          expect(
            host.querySelector('input[autocomplete="one-time-code"]'),
          ).not.toBeNull(),
        );
        await input(
          host.querySelector<HTMLInputElement>(
            'input[autocomplete="one-time-code"]',
          ),
          "123456",
        );
        await click(
          Array.from(host.querySelectorAll("button")).find(
            (b) => b.textContent === i18n.t("auth.verifySecondFactor"),
          ),
        );
      }
      await waitEditor();
      expect(location.pathname + location.search + location.hash).toBe(
        "/ai/router",
      );
      expect(f.mock.calls.filter(([p]) => p === signin)).toHaveLength(1);
      expect(f.mock.calls.filter(([p]) => p === mfa)).toHaveLength(
        Number(challenged),
      );
    },
  );
  it("withdraws on SPA exit and opens a blank form on return", async () => {
    stub((p) => (p === me ? response(account("one")) : response({ count: 0 })));
    await mount();
    await waitEditor();
    await input(editor(), "private");
    const home = host.querySelector<HTMLAnchorElement>('nav a[href="/"]');
    await click(home);
    await vi.waitFor(() => expect(editor()).toBeNull());
    await click(
      host.querySelector<HTMLAnchorElement>('nav a[href="/ai/router"]'),
    );
    await waitEditor();
    expect(editor()?.value).toBe("");
  });
});

function stubProfileShell(
  identityResponse: () => Response | Promise<Response>,
  activeRead?: () => Promise<Response>,
) {
  const def = {
    name: "My 5th",
    activity: "design",
    destination: "Design desk",
    location: "remote",
    harness: "ChatGPT Web",
    model: "GPT-6.2 Sol",
    variant: "",
    reasoning: { kind: "fixed", value: "Medium" },
    persona: "A designer",
    capabilities: ["text"],
  };
  const base = "/v1/me/agent-profiles";
  return stub((p) => {
    if (p === me) {
      return identityResponse();
    }
    if (p === caps) {
      return publicCaps();
    }
    if (p === unread) {
      return response({ count: 0 });
    }
    if (p === base) {
      return response([]);
    }
    if (p === base + "/active-catalogue") {
      return (
        activeRead?.() ??
        response({
          owner: "one",
          count: 1,
          profiles: [
            {
              id: "00000000-0000-4000-8000-000000000023",
              writeVersion: 2,
              materialRevision: 2,
              definition: def,
            },
          ],
        })
      );
    }
    throw Error("unexpected request " + p);
  });
}
function button(name: string) {
  return Array.from(host.querySelectorAll("button")).find(
    (el) => el.textContent === name,
  );
}

it("requires explicit management load, admits one personal declaration in the existing shell, and never fetches management data on private editing or Stay", async () => {
  const f = stubProfileShell(() => response(account("one")));
  const base = "/v1/me/agent-profiles";
  await mount();
  await waitEditor();
  await input(editor(), "PRIVATE-TASK-NEVER-SEND");
  await click(button("Use my profiles"));
  expect(location.pathname).toBe("/ai/router");
  await click(button("Stay"));
  expect(editor()?.value).toBe("PRIVATE-TASK-NEVER-SEND");
  await click(button("Use my profiles"));
  await click(button("Discard and leave"));
  await vi.waitFor(() =>
    expect(button("Use my catalogue in the router")?.disabled).toBe(false),
  );
  expect(location.pathname).toBe("/ai/profiles");
  expect(f.mock.calls.map(([url]) => url)).not.toContain(
    base + "/active-catalogue",
  );
  await click(button("Use my catalogue in the router"));
  await waitEditor();
  expect(editor()?.value).toBe("");
  expect(host.textContent).toContain("4 common starters + 1 personal");
  expect(host.textContent).toContain("Design desk");
  const seen = f.mock.calls.length;
  await input(editor(), "ANOTHER-PRIVATE-TASK");
  await click(button("Assess this request"));
  expect(f.mock.calls).toHaveLength(seen);
  expect(JSON.stringify(f.mock.calls)).not.toContain("PRIVATE-TASK");
});

async function refreshIdentity() {
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["currentUser"] });
  });
}
async function loadPersonal() {
  await vi.waitFor(() =>
    expect(button("Use my catalogue in the router")?.disabled).toBe(false),
  );
  await click(button("Use my catalogue in the router"));
  await waitEditor();
}

it("drops the active personal catalogue before rendering a new session of the same account and requires an explicit reload", async () => {
  window.history.replaceState(null, "", "/ai/profiles");
  let identity = account("one");
  const calls = stubProfileShell(() => response(identity));
  const reads = () =>
    calls.mock.calls.filter(([p]) => p.endsWith("/active-catalogue")).length;
  await mount();
  await loadPersonal();
  expect(host.textContent).toContain("4 common starters + 1 personal");
  expect(host.textContent).toContain("Design desk");
  await input(editor(), "previous session");
  identity = { ...identity, sessionView: "new-session" };
  await refreshIdentity();
  await vi.waitFor(() => expect(editor()?.value).toBe(""));
  expect(host.textContent).not.toContain("4 common starters + 1 personal");
  expect(host.textContent).not.toContain("Design desk");
  expect(reads()).toBe(1);
  await click(button("Use my profiles"));
  await loadPersonal();
  expect(host.textContent).toContain("Design desk");
  expect(reads()).toBe(2);
});

it("ignores an in-flight catalogue reply after a same-account session replacement", async () => {
  window.history.replaceState(null, "", "/ai/profiles");
  const delayed = deferred<Response>();
  let identity = account("one");
  const calls = stubProfileShell(
    () => response(identity),
    () => delayed.promise,
  );
  await mount();
  await vi.waitFor(() =>
    expect(button("Use my catalogue in the router")?.disabled).toBe(false),
  );
  await click(button("Use my catalogue in the router"));
  identity = { ...identity, sessionView: "new-session" };
  await refreshIdentity();
  await vi.waitFor(() =>
    expect(button("Use my catalogue in the router")?.disabled).toBe(false),
  );
  await act(async () =>
    delayed.resolve(response({ owner: "one", count: 0, profiles: [] })),
  );
  expect(location.pathname).toBe("/ai/profiles");
  expect(editor()).toBeNull();
  expect(
    calls.mock.calls.filter(([p]) => p.endsWith("/active-catalogue")),
  ).toHaveLength(1);
});

it.each([
  "same session",
  "new session",
  "other account",
  "refused",
  "departure",
] as const)(
  "hides an unsaved profile during an IAM outage and restores it only for the same uninterrupted manager (%s)",
  async (recovery) => {
    window.history.replaceState(null, "", "/ai/profiles");
    const previous = account("one");
    let identity = () => response(previous);
    const calls = stubProfileShell(() => identity());
    await mount();
    await vi.waitFor(() =>
      expect(button("New blank draft")?.disabled).toBe(false),
    );
    await click(button("New blank draft"));
    const name = () => host.querySelector<HTMLInputElement>("form input");
    await input(name(), "tab-only draft");
    identity = () => error(503, "service.unavailable");
    await refreshIdentity();
    await vi.waitFor(() =>
      expect(host.querySelector('main [role="alert"]')).not.toBeNull(),
    );
    expect(name()).toBeNull();
    expect(button("Save")).toBeUndefined();
    if (recovery === "departure") {
      await click(host.querySelector<HTMLAnchorElement>('nav a[href="/"]'));
    }
    identity = () => {
      if (recovery === "refused") {
        return refuse();
      }
      if (recovery === "other account") {
        return response(account("two"));
      }
      if (recovery === "new session") {
        return response({ ...previous, sessionView: "renewed" });
      }
      return response(previous);
    };
    await refreshIdentity();
    if (recovery === "refused") {
      await vi.waitFor(() => expect(location.pathname).toBe("/signin"));
      identity = () => response(previous);
      await refreshIdentity();
    } else if (recovery === "departure") {
      await click(
        host.querySelector<HTMLAnchorElement>('nav a[href="/ai/profiles"]'),
      );
    }
    await vi.waitFor(() =>
      expect(button("New blank draft")?.disabled).toBe(false),
    );
    if (recovery === "same session") {
      expect(name()?.value).toBe("tab-only draft");
    } else {
      expect(name()).toBeNull();
    }
    expect(calls.mock.calls.every(([, init]) => init.method === "GET")).toBe(
      true,
    );
    expect(JSON.stringify(calls.mock.calls)).not.toContain("tab-only draft");
  },
);

it("keeps a paused manager draft hidden while the resumed identity request is still in flight", async () => {
  window.history.replaceState(null, "", "/ai/profiles");
  const user = account("one");
  const resumed = deferred<Response>();
  let identityReads = 0;
  stubProfileShell(() =>
    ++identityReads === 1 ? response(user) : resumed.promise,
  );
  await mount();
  await vi.waitFor(() =>
    expect(button("New blank draft")?.disabled).toBe(false),
  );
  await click(button("New blank draft"));
  const name = () => host.querySelector<HTMLInputElement>("form input");
  await input(name(), "survives pause");
  await act(async () => {
    onlineManager.setOnline(false);
    void client.invalidateQueries({ queryKey: ["currentUser"] });
  });
  await vi.waitFor(() => expect(name()).toBeNull());
  await act(async () => onlineManager.setOnline(true));
  await vi.waitFor(() => expect(identityReads).toBe(2));
  expect(name()).toBeNull();
  await act(async () => resumed.resolve(response(user)));
  await vi.waitFor(() => expect(name()?.value).toBe("survives pause"));
});

it("dismisses a retired manager rather than painting a delayed response across account lifetimes", async () => {
  window.history.replaceState(null, "", "/ai/profiles");
  const delayed = deferred<Response>();
  const profilePath = "/v1/me/agent-profiles";
  let owner = "A",
    visits = 0;
  const emptyRow = (id: string, name: string) => ({
    id,
    state: "draft",
    writeVersion: 1,
    materialRevision: 1,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    definition: {
      name,
      activity: null,
      harness: "",
      destination: "",
      location: null,
      model: "",
      variant: "",
      reasoning: null,
      persona: "",
      instructions: "",
      capabilities: [],
    },
  });
  const requests = stub((p, init) => {
    if (p === me) {
      return response(account(owner));
    }
    if (p === unread) {
      return response({ count: 0 });
    }
    if (p === caps) {
      return publicCaps();
    }
    if (p === profilePath) {
      expect(new Headers(init.headers).get("x-nolia-session-view")).toBe(
        "view:" + owner,
      );
      if (owner === "B") {
        return response([emptyRow("b", "Visible B")]);
      }
      return ++visits === 1
        ? response([emptyRow("a", "Private A")])
        : delayed.promise;
    }
    throw new Error("Unscheduled request");
  });
  await mount();
  const button = (label: string) =>
    Array.from(host.querySelectorAll("button")).find(
      (el) => el.textContent === label,
    );
  await vi.waitFor(() => expect(host.textContent).toContain("Private A"));
  await click(button("Edit"));
  expect(host.querySelector("form")).not.toBeNull();
  await click(button("Reload list"));
  owner = "B";
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["currentUser"] });
  });
  await vi.waitFor(() => expect(host.textContent).toContain("Visible B"));
  await act(async () => delayed.resolve(response([emptyRow("a", "Stale A")])));
  expect(host.textContent).not.toContain("Private A");
  expect(host.textContent).not.toContain("Stale A");
  expect(host.querySelector("form")).toBeNull();
  expect(requests.mock.calls.filter(([p]) => p === profilePath)).toHaveLength(
    3,
  );
});

it("discards the private editor on a confirmed cross-tab session change without treating that notice as an identity", async () => {
  let active = true;
  const f = stub((p) => {
    if (p === me) {
      return active ? response(account("old")) : refuse();
    }
    if (p === caps) {
      return publicCaps();
    }
    return response({ count: 0 });
  });
  await mount();
  await waitEditor();
  await input(editor(), "Old private text");
  active = false;
  await act(async () => {
    announceSessionChange();
    await vi.waitFor(() =>
      expect(client.getQueryData(["currentUser"])).toBeNull(),
    );
  });
  await vi.waitFor(() => expect(editor()).toBeNull());
  expect(client.getQueryData(["currentUser"])).toBeNull();
  expect(f.mock.calls.every(([p]) => [me, unread, caps].includes(p))).toBe(
    true,
  );
});

it("hears a material change in another tab during a management read and requires a new deliberate load", async () => {
  window.history.replaceState(null, "", "/ai/profiles");
  const owner = "owner-A",
    path = "/v1/me/agent-profiles",
    id = "00000000-0000-4000-8000-000000000033";
  const delayed = deferred<Response>(),
    fresh = { owner, count: 0, profiles: [] };
  let reads = 0;
  stub((p) => {
    if (p === me) {
      return response(account(owner));
    }
    if (p === unread) {
      return response({ count: 0 });
    }
    if (p === path) {
      return response([]);
    }
    if (p === path + "/active-catalogue") {
      return ++reads === 1 ? delayed.promise : response(fresh);
    }
    throw new Error("Unscheduled request");
  });
  const button = () =>
    Array.from(host.querySelectorAll("button")).find(
      (el) => el.textContent === "Use my catalogue in the router",
    );
  await mount();
  await vi.waitFor(() => expect(button()?.disabled).toBe(false));
  await click(button());
  const delivery = vi.spyOn(CatalogueHandoff.prototype, "notify");
  const bus = profileChanges(owner, vi.fn());
  try {
    await act(async () => {
      bus.publish(id);
      await vi.waitFor(() => expect(delivery).toHaveBeenCalledWith(owner, id));
    });
    await act(async () =>
      delayed.resolve(
        response({
          ...fresh,
          count: 1,
          profiles: [
            {
              id,
              writeVersion: 1,
              materialRevision: 1,
              definition: {
                name: "Archived",
                activity: "design",
                harness: "ChatGPT Web",
                destination: "Desk",
                location: "remote",
                model: "GPT-6.2 Sol",
                variant: "",
                reasoning: { kind: "fixed", value: "Medium" },
                persona: "Owner",
                capabilities: ["text"],
              },
            },
          ],
        }),
      ),
    );
    expect(location.pathname).toBe("/ai/profiles");
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(editor()).toBeNull();
    expect(reads).toBe(1);
    await click(button());
    await waitEditor();
    expect(host.textContent).toContain("4 common starters + 0 personal");
    expect(host.textContent).not.toContain("Archived");
    expect(reads).toBe(2);
  } finally {
    bus.close();
    delivery.mockRestore();
  }
});
